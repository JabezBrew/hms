use super::{valid_code, RosterError};
use chrono::{NaiveDate, NaiveTime};
use hms_domain::roster::{RosterLocalHours, MAX_PUBLISH_ENTRIES};

pub(super) struct Row {
    pub line: u16,
    pub date: NaiveDate,
    pub duty_code: String,
    pub team_code: String,
    pub hours: Option<RosterLocalHours>,
}

pub(super) fn parse(text: &str) -> anyhow::Result<Vec<Row>> {
    let records = records(text.trim_start_matches('\u{feff}'))?;
    let mut records = records.into_iter();
    let (_, header) = records.next().ok_or(RosterError::Invalid)?;
    let header: Vec<_> = header.iter().map(|s| s.trim()).collect();
    let lookup = |key| header.iter().position(|value| *value == key);
    let date = lookup("date").ok_or(RosterError::Invalid)?;
    let duty = lookup("duty_type_code").ok_or(RosterError::Invalid)?;
    let team = lookup("team_code").ok_or(RosterError::Invalid)?;
    let start = lookup("start_time");
    let end = lookup("end_time");
    if header.len() != 3 + usize::from(start.is_some()) + usize::from(end.is_some())
        || start.is_some() != end.is_some()
    {
        return Err(RosterError::Invalid.into());
    }
    let mut output = Vec::new();
    for (line, fields) in records {
        if fields.len() != header.len() {
            return Err(RosterError::Invalid.into());
        }
        let field = |i| fields.get(i).map(|s: &String| s.trim()).unwrap_or_default();
        let date =
            NaiveDate::parse_from_str(field(date), "%Y-%m-%d").map_err(|_| RosterError::Invalid)?;
        let (duty_code, team_code) = (field(duty), field(team));
        if !valid_code(duty_code) || !valid_code(team_code) {
            return Err(RosterError::Invalid.into());
        }
        let hours = match (
            start.map(field).filter(|s| !s.is_empty()),
            end.map(field).filter(|s| !s.is_empty()),
        ) {
            (None, None) => None,
            (Some(start), Some(end)) => {
                let starts_local =
                    NaiveTime::parse_from_str(start, "%H:%M").map_err(|_| RosterError::Invalid)?;
                let ends_local =
                    NaiveTime::parse_from_str(end, "%H:%M").map_err(|_| RosterError::Invalid)?;
                if starts_local == ends_local {
                    return Err(RosterError::Invalid.into());
                }
                Some(RosterLocalHours {
                    starts_local,
                    ends_local,
                    is_24_hour: false,
                })
            }
            _ => return Err(RosterError::Invalid.into()),
        };
        output.push(Row {
            line,
            date,
            duty_code: duty_code.into(),
            team_code: team_code.into(),
            hours,
        });
    }
    if output.is_empty() {
        return Err(RosterError::Invalid.into());
    }
    Ok(output)
}

#[derive(PartialEq, Eq)]
enum Field {
    Empty,
    Plain,
    Quoted,
    Closed,
}

// A bounded RFC 4180-style parser. Quoted commas and escaped double quotes
// remain field content, while CRLF and LF preserve the original row numbers.
fn records(text: &str) -> anyhow::Result<Vec<(u16, Vec<String>)>> {
    let mut state = Field::Empty;
    let mut chars = text.chars().peekable();
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut cell = String::new();
    let mut line = 1u16;
    let mut row_start = line;
    while let Some(ch) = chars.next() {
        if state == Field::Quoted {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cell.push('"');
                } else {
                    state = Field::Closed;
                }
            } else {
                if ch == '\n' {
                    line = line.checked_add(1).ok_or(RosterError::Invalid)?;
                }
                cell.push(ch);
            }
            continue;
        }
        match ch {
            '"' if state == Field::Empty => state = Field::Quoted,
            '"' => return Err(RosterError::Invalid.into()),
            ',' => {
                row.push(std::mem::take(&mut cell));
                if row.len() >= 5 {
                    return Err(RosterError::Invalid.into());
                }
                state = Field::Empty;
            }
            '\r' | '\n' => {
                if ch == '\r' && chars.peek() == Some(&'\n') {
                    chars.next();
                }
                row.push(std::mem::take(&mut cell));
                finish_record(&mut rows, row_start, std::mem::take(&mut row))?;
                state = Field::Empty;
                line = line.checked_add(1).ok_or(RosterError::Invalid)?;
                row_start = line;
            }
            _ if state == Field::Closed => return Err(RosterError::Invalid.into()),
            _ if ch.is_control() && ch != '\t' => return Err(RosterError::Invalid.into()),
            _ => {
                state = Field::Plain;
                cell.push(ch);
            }
        }
    }
    if state == Field::Quoted {
        return Err(RosterError::Invalid.into());
    }
    row.push(cell);
    finish_record(&mut rows, row_start, row)?;
    Ok(rows)
}

fn finish_record(
    rows: &mut Vec<(u16, Vec<String>)>,
    line: u16,
    fields: Vec<String>,
) -> anyhow::Result<()> {
    if fields.len() != 1 || !fields[0].trim().is_empty() {
        if rows.len() > MAX_PUBLISH_ENTRIES {
            return Err(RosterError::Invalid.into());
        }
        rows.push((line, fields));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_physical_lines_and_allows_quoted_legacy_fields() {
        let parsed=parse("\u{feff}date,duty_type_code,team_code,start_time,end_time\r\n\r\n\"2030-05-01\",DUTY,TEAM,\"22:00\",\"06:00\"\r\n").unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].line, 3);
        assert_eq!(parsed[0].team_code, "TEAM");
        assert!(parsed[0].hours.unwrap().ends_local < parsed[0].hours.unwrap().starts_local);
    }

    #[test]
    fn rejects_unsupported_sensitive_columns_and_ambiguous_times() {
        assert!(
            parse("date,duty_type_code,team_code,patient_name\n2030-05-01,DUTY,TEAM,Example")
                .is_err()
        );
        assert!(parse(
            "date,duty_type_code,team_code,start_time,end_time\n2030-05-01,DUTY,TEAM,22:00,"
        )
        .is_err());
        assert!(parse(
            "date,duty_type_code,team_code,start_time,end_time\n2030-05-01,DUTY,TEAM,22:00,22:00"
        )
        .is_err());
    }
}
