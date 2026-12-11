package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSyntheticReadOnlyPool(t *testing.T) {
	cfg, err := poolConfig("postgres://tester@127.0.0.1:5433/hms_v2_test_go_lab_example", 4)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.MaxConns != 4 || cfg.ConnConfig.Port != 5433 || cfg.ConnConfig.RuntimeParams["default_transaction_read_only"] != "on" || len(cfg.ConnConfig.Fallbacks) != 0 {
		t.Fatal("unexpected connection policy")
	}
	for _, dsn := range []string{
		"postgres://tester@127.0.0.1/hms",
		"postgres://tester@db.example/hms_v2_test_go_lab_example",
		"postgres://tester@127.0.0.1/hms_v2_test_go_lab_example?host=elsewhere",
		"postgres://tester@127.0.0.1/hms_v2_test_go_lab_example?options=-crole%3Dother",
		"postgres://tester@127.0.0.1/hms_v2_test_go_lab_example%2Felse",
	} {
		if _, err := poolConfig(dsn, 4); err == nil {
			t.Error("accepted non-isolated connection")
		}
	}
}

func TestMalformedRequestStopsBeforeDatabase(t *testing.T) {
	for _, body := range []string{
		"{}",
		`{"viewer_id":"10000000-0000-4000-8000-000000000001","facility_id":"00000000-0000-0000-0000-000000000000","limit":2}`,
		`{"viewer_id":"10000000-0000-4000-8000-000000000001","facility_id":"10000000-0000-4000-8000-000000000002","limit":101}`,
		`{"viewer_id":"10000000-0000-4000-8000-000000000001","facility_id":"10000000-0000-4000-8000-000000000002","limit":2,"cursor":{"id":"bad"}}`,
		`{"viewer_id":"10000000-0000-4000-8000-000000000001","facility_id":"10000000-0000-4000-8000-000000000002","limit":2,"other":true}`,
	} {
		r := httptest.NewRequest(http.MethodPost, "/orders", strings.NewReader(body))
		rec := httptest.NewRecorder()
		worker{}.ServeHTTP(rec, r)
		if rec.Code != http.StatusBadRequest {
			t.Fatal(rec.Code)
		}
	}
}

func TestRFC3339WireTimeMatchesChrono(t *testing.T) {
	for input, want := range map[string]string{
		"2026-01-01T00:00:00+00:00":       "2026-01-01T00:00:00Z",
		"2026-01-01T00:00:00.12+00:00":    "2026-01-01T00:00:00.120Z",
		"2026-01-01T02:00:00.12345+02:00": "2026-01-01T00:00:00.123450Z",
	} {
		var v instant
		if err := json.Unmarshal([]byte(`"`+input+`"`), &v); err != nil {
			t.Fatal(err)
		}
		got, err := json.Marshal(v)
		if err != nil || string(got) != `"`+want+`"` {
			t.Fatalf("unexpected wire timestamp %s", got)
		}
	}
}

func TestOrderedDefinitionValidatesHistoricalObservation(t *testing.T) {
	valid := `{"state":"legacy_unknown","catalog_version":null,"captured_at":null,"code":null,"name":null,"category":null,"specimen_type":null,"result_unit":null}`
	for _, raw := range []string{strings.Replace(valid, `"code":null,`, "", 1), strings.Replace(valid, `"code"`, `"other"`, 1)} {
		var invalid orderedDefinition
		if json.Unmarshal([]byte(raw), &invalid) == nil {
			t.Fatal("accepted an invalid wire shape")
		}
	}
	var unknown orderedDefinition
	if err := json.Unmarshal([]byte(valid), &unknown); err != nil {
		t.Fatal(err)
	}
	if !(orderedDefinition{State: "legacy_unknown"}).valid() {
		t.Fatal("unknown history refused")
	}
	v, code := "001", "test"
	base := orderedDefinition{State: "captured", CatalogVersion: &v, CapturedAt: &instant{time.Unix(10, 0)}, Name: &code, Code: &code, SpecimenType: &code}
	if base.valid() {
		t.Fatal("noncanonical version accepted")
	}
	v = "9007199254740993"
	if !base.valid() {
		t.Fatal("exact version refused")
	}
	base.State = "legacy_unknown"
	if base.valid() {
		t.Fatal("inferred history accepted")
	}
}
