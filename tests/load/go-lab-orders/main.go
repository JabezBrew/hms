// Command go-lab-orders runs a synthetic benchmark worker behind the Rust
// authorization gateway. It only listens on an owner-private Unix socket.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

type uuid = pgtype.UUID

// Chrono emits exactly 0, 3, or 6 fractional digits for PostgreSQL timestamps.
type instant struct{ time.Time }

func (v instant) MarshalJSON() ([]byte, error) {
	t := v.UTC()
	layout := "2006-01-02T15:04:05"
	switch {
	case t.Nanosecond() == 0:
	case t.Nanosecond()%1_000_000 == 0:
		layout += ".000"
	default:
		layout += ".000000"
	}
	return json.Marshal(t.Format(layout + "Z"))
}

type cursor struct {
	OccurredAt time.Time `json:"occurred_at"`
	ID         uuid      `json:"id"`
}

type listRequest struct {
	Facility uuid    `json:"facility_id"`
	Viewer   uuid    `json:"viewer_id"`
	Limit    int     `json:"limit"`
	Cursor   *cursor `json:"cursor"`
}

func (r listRequest) valid() bool {
	nonzero := func(id uuid) bool { return id.Valid && id.Bytes != [16]byte{} }
	return nonzero(r.Facility) && nonzero(r.Viewer) && r.Limit >= 1 && r.Limit <= 100 &&
		(r.Cursor == nil || (!r.Cursor.OccurredAt.IsZero() && r.Cursor.ID.Valid))
}

type orderedDefinition struct {
	State          string   `json:"state"`
	CatalogVersion *string  `json:"catalog_version"`
	CapturedAt     *instant `json:"captured_at"`
	Code           *string  `json:"code"`
	Name           *string  `json:"name"`
	Category       *string  `json:"category"`
	SpecimenType   *string  `json:"specimen_type"`
	ResultUnit     *string  `json:"result_unit"`
}

func (d *orderedDefinition) UnmarshalJSON(data []byte) error {
	// Rust's domain decoder requires all eight keys, including nullable keys
	// on legacy rows. Reject a missing key or an unexpected extension here too.
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	keys := [...]string{"state", "catalog_version", "captured_at", "code", "name", "category", "specimen_type", "result_unit"}
	if len(fields) != len(keys) {
		return errors.New("invalid ordered definition")
	}
	for _, key := range keys {
		if _, ok := fields[key]; !ok {
			return errors.New("invalid ordered definition")
		}
	}
	type wire orderedDefinition
	var value wire
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	*d = orderedDefinition(value)
	if !d.valid() {
		return errors.New("invalid ordered definition")
	}
	return nil
}

func (d orderedDefinition) valid() bool {
	switch d.State {
	case "legacy_unknown":
		return d.CatalogVersion == nil && d.CapturedAt == nil && d.Code == nil && d.Name == nil &&
			d.Category == nil && d.SpecimenType == nil && d.ResultUnit == nil
	case "captured":
		if d.CatalogVersion == nil || d.CapturedAt == nil || d.Name == nil || d.Code == nil || d.SpecimenType == nil {
			return false
		}
		version, err := strconv.ParseInt(*d.CatalogVersion, 10, 64)
		return err == nil && version > 0 && strconv.FormatInt(version, 10) == *d.CatalogVersion
	default:
		return false
	}
}

type testSummary struct {
	OrderedDefinition orderedDefinition `json:"ordered_definition"`
	ID                uuid              `json:"id"`
	Code              string            `json:"code"`
	Name              string            `json:"name"`
	ShortName         string            `json:"short_name"`
	SpecimenType      string            `json:"specimen_type"`
	Unit              *string           `json:"unit"`
	ResultUnit        *string           `json:"result_unit"`
}

type orderTest struct {
	ID     uuid        `json:"id"`
	TestID uuid        `json:"test_id"`
	Test   testSummary `json:"test"`
	// The Rust order-list SQL always projects NULL for nested results.
	Result json.RawMessage `json:"result"`
}

type specimen struct {
	ID           uuid    `json:"id"`
	OrderID      uuid    `json:"order_id"`
	PatientID    uuid    `json:"patient_id"`
	PatientCode  string  `json:"patient_code"`
	SpecimenType string  `json:"specimen_type"`
	Status       string  `json:"status"`
	CollectedAt  instant `json:"collected_at"`
}

type order struct {
	Eligibility string      `json:"order_verification_eligibility"`
	ID          uuid        `json:"id"`
	PatientID   uuid        `json:"patient_id"`
	EncounterID uuid        `json:"encounter_id"`
	VisitID     uuid        `json:"visit_id"`
	PatientCode string      `json:"patient_code"`
	Priority    string      `json:"priority"`
	Status      string      `json:"status"`
	OrderedAt   instant     `json:"ordered_at"`
	TestCount   int64       `json:"test_count"`
	Tests       []orderTest `json:"order_tests"`
	Specimens   []specimen  `json:"specimens"`
}

func (o order) valid() bool {
	if !slices.Contains([]string{"eligible", "own_entry", "no_pending_results", "unavailable"}, o.Eligibility) ||
		!slices.Contains([]string{"routine", "urgent", "stat"}, o.Priority) ||
		!slices.Contains([]string{"ordered", "specimen_collected", "result_entered", "verified", "cancelled"}, o.Status) {
		return false
	}
	for _, t := range o.Tests {
		if !t.Test.OrderedDefinition.valid() || string(t.Result) != "null" {
			return false
		}
	}
	for _, s := range o.Specimens {
		if !slices.Contains([]string{"collected", "received", "rejected"}, s.Status) {
			return false
		}
	}
	return true
}

type pageInfo struct {
	NextCursor *string `json:"next_cursor"`
	HasNext    bool    `json:"has_next"`
	Limit      int     `json:"limit"`
}

type response struct {
	Data []order  `json:"data"`
	Page pageInfo `json:"page"`
	Meta struct{} `json:"meta"`
}

type worker struct {
	db          *pgxpool.Pool
	first, next string
}

func (w worker) list(ctx context.Context, req listRequest) (response, error) {
	stmt := w.first
	args := []any{req.Viewer, req.Facility}
	if req.Cursor != nil {
		stmt = w.next
		args = append(args, req.Cursor.OccurredAt, req.Cursor.ID)
	}
	args = append(args, int64(req.Limit+1))
	rows, err := w.db.Query(ctx, stmt, args...)
	if err != nil {
		return response{}, err
	}
	defer rows.Close()
	result := response{Data: make([]order, 0, req.Limit), Page: pageInfo{Limit: req.Limit}}
	for rows.Next() {
		var o order
		if err := rows.Scan(&o.ID, &o.PatientID, &o.EncounterID, &o.VisitID, &o.PatientCode,
			&o.Priority, &o.Status, &o.OrderedAt.Time, &o.TestCount, &o.Tests, &o.Specimens, &o.Eligibility); err != nil {
			return response{}, err
		}
		if !o.valid() {
			return response{}, errors.New("invalid projection")
		}
		if len(result.Data) == req.Limit {
			last := result.Data[req.Limit-1]
			next := fmt.Sprintf("%d:%s", last.OrderedAt.UnixMicro(), last.ID.String())
			result.Page.HasNext = true
			result.Page.NextCursor = &next
		} else {
			result.Data = append(result.Data, o)
		}
	}
	return result, rows.Err()
}

func (w worker) ServeHTTP(res http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost || r.URL.Path != "/orders" || r.URL.RawQuery != "" {
		http.NotFound(res, r)
		return
	}
	var req listRequest
	dec := json.NewDecoder(http.MaxBytesReader(res, r.Body, 2048))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(&struct{}{}) != io.EOF || !req.valid() {
		http.Error(res, "invalid benchmark request", http.StatusBadRequest)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	out, err := w.list(ctx, req)
	if err != nil {
		http.Error(res, "query failed", http.StatusConflict)
		return
	}
	data, err := json.Marshal(out)
	if err != nil {
		http.Error(res, "projection failed", http.StatusConflict)
		return
	}
	res.Header().Set("Content-Type", "application/json")
	_, _ = res.Write(data)
}

var dbName = regexp.MustCompile(`^hms_v2_test_go_lab_[a-z0-9_]+$`)

func poolConfig(dsn string, size int) (*pgxpool.Config, error) {
	invalid := errors.New("expected isolated local synthetic database")
	u, err := url.Parse(dsn)
	if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") ||
		!net.ParseIP(u.Hostname()).IsLoopback() || u.User == nil || u.User.Username() == "" ||
		u.Fragment != "" || len(u.Path) < 2 || !dbName.MatchString(u.Path[1:]) || len(u.Path[1:]) > 63 ||
		(u.RawQuery != "" && u.RawQuery != "sslmode=disable") || size < 1 || size > 32 {
		return nil, invalid
	}
	// Supplying an explicit port and sslmode keeps driver defaults from changing the target.
	if u.Port() == "" {
		u.Host = net.JoinHostPort(u.Hostname(), "5432")
	}
	u.RawQuery = "sslmode=disable"
	cfg, err := pgxpool.ParseConfig(u.String())
	if err != nil || cfg.ConnConfig.Host != u.Hostname() || cfg.ConnConfig.Database != u.Path[1:] {
		return nil, invalid
	}
	cfg.ConnConfig.Fallbacks = nil
	cfg.ConnConfig.RuntimeParams = map[string]string{"default_transaction_read_only": "on", "timezone": "UTC"}
	cfg.MinConns = 0
	cfg.MinIdleConns = 0
	cfg.MaxConns = int32(size)
	return cfg, nil
}

func privateDir(path string) bool {
	s, err := os.Lstat(path)
	if err != nil || !s.IsDir() || s.Mode().Perm() != 0700 {
		return false
	}
	st, ok := s.Sys().(*syscall.Stat_t)
	return ok && int(st.Uid) == os.Getuid()
}

func run() error {
	sock := os.Getenv("HMS_LAB_TRIAL_SOCKET")
	sqlDir := os.Getenv("HMS_TRIAL_SQL_DIR")
	if !filepath.IsAbs(sock) || !privateDir(filepath.Dir(sock)) || !privateDir(sqlDir) {
		return errors.New("expected private socket and SQL directories")
	}
	size := 4
	if v := os.Getenv("HMS_LAB_TRIAL_POOL_SIZE"); v != "" {
		var err error
		size, err = strconv.Atoi(v)
		if err != nil {
			return errors.New("invalid pool size")
		}
	}
	cfg, err := poolConfig(os.Getenv("HMS_TRIAL_DSN"), size)
	if err != nil {
		return err
	}
	readSQL := func(name string) (string, error) {
		p := filepath.Join(sqlDir, name)
		s, err := os.Lstat(p)
		if err != nil || !s.Mode().IsRegular() || s.Size() < 1 || s.Size() > 131072 {
			return "", errors.New("missing exported SQL")
		}
		b, err := os.ReadFile(p)
		return string(b), err
	}
	first, err := readSQL("first.sql")
	if err != nil {
		return errors.New("cannot read first page SQL")
	}
	next, err := readSQL("next.sql")
	if err != nil {
		return errors.New("cannot read next page SQL")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return errors.New("cannot initialize database pool")
	}
	defer db.Close()
	if err := db.Ping(ctx); err != nil {
		return errors.New("synthetic database unavailable")
	}
	l, err := net.Listen("unix", sock)
	if err != nil {
		return errors.New("cannot open private benchmark socket")
	}
	defer l.Close()
	if err := os.Chmod(sock, 0600); err != nil {
		return errors.New("cannot protect private socket")
	}
	srv := http.Server{Handler: worker{db, first, next}, ReadTimeout: 5 * time.Second, WriteTimeout: 12 * time.Second,
		IdleTimeout: 30 * time.Second, MaxHeaderBytes: 8192, ErrorLog: log.New(io.Discard, "", 0)}
	return srv.Serve(l)
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
