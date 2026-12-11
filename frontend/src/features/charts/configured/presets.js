// Legacy starter definitions from backend/apps/charts/system_templates.py.
// A facility publishes its own reviewed copy before clinical use.
export const chartPresets = [
  { title: "Vital Signs Trend Chart", scope: "encounter", fields: [
    {"key": "temperature", "label": "Temperature", "required": false, "rule": {"kind": "numeric", "bounds": {"unit": "°C", "min": 35, "max": 42, "critical_low": 36, "critical_high": 39}}},
    {"key": "blood_pressure", "label": "Blood Pressure", "required": true, "rule": {"kind": "paired", "components": [{"key": "systolic", "label": "Systolic", "bounds": {"unit": "mmHg", "critical_low": 90, "critical_high": 180}}, {"key": "diastolic", "label": "Diastolic", "bounds": {"unit": "mmHg", "critical_low": 60, "critical_high": 110}}]}},
    {"key": "heart_rate", "label": "Heart Rate", "required": false, "rule": {"kind": "numeric", "bounds": {"unit": "bpm", "min": 30, "max": 220, "critical_low": 50, "critical_high": 120}}},
    {"key": "respiratory_rate", "label": "Respiratory Rate", "required": false, "rule": {"kind": "numeric", "bounds": {"unit": "/min", "min": 8, "max": 60, "critical_low": 10, "critical_high": 30}}},
    {"key": "oxygen_saturation", "label": "SpO2", "required": false, "rule": {"kind": "numeric", "bounds": {"unit": "%", "min": 50, "max": 100, "critical_low": 92}}},
    {"key": "pain_level", "label": "Pain Score", "required": false, "rule": {"kind": "scale", "step": 1, "bounds": {"min": 0, "max": 10, "critical_high": 8, "inclusive_critical": true}}},
  ] },
  { title: "Fluid Balance Chart", scope: "admission", fields: [
    {"key": "intake_ml", "label": "Intake (mL)", "required": false, "rule": {"kind": "numeric", "bounds": {"unit": "mL", "min": 0, "max": 5000}}},
    {"key": "output_ml", "label": "Output (mL)", "required": false, "rule": {"kind": "numeric", "bounds": {"unit": "mL", "min": 0, "max": 5000}}},
    {"key": "intake_route", "label": "Intake Route", "required": false, "rule": {"kind": "select", "options": [{"value": "oral", "label": "Oral"}, {"value": "iv", "label": "IV"}, {"value": "enteral", "label": "Enteral"}, {"value": "blood", "label": "Blood Products"}]}},
    {"key": "output_source", "label": "Output Source", "required": false, "rule": {"kind": "select", "options": [{"value": "urine", "label": "Urine"}, {"value": "vomit", "label": "Vomit"}, {"value": "stool", "label": "Stool"}, {"value": "drain", "label": "Drain"}, {"value": "other", "label": "Other"}]}},
    {"key": "net_balance", "label": "Net Balance", "required": false, "rule": {"kind": "calculated", "terms": [{"field": "intake_ml", "subtract": false}, {"field": "output_ml", "subtract": true}], "bounds": {}}},
  ] },
  { title: "Pain Assessment Chart", scope: "encounter", fields: [
    {"key": "pain_score", "label": "Pain Score", "required": true, "rule": {"kind": "scale", "step": 1, "bounds": {"min": 0, "max": 10, "critical_high": 8, "inclusive_critical": true}}},
    {"key": "pain_location", "label": "Pain Location", "required": true, "rule": {"kind": "body_map"}},
    {"key": "pain_quality", "label": "Pain Quality", "required": false, "rule": {"kind": "select", "options": [{"value": "sharp", "label": "Sharp"}, {"value": "dull", "label": "Dull"}, {"value": "burning", "label": "Burning"}, {"value": "cramping", "label": "Cramping"}, {"value": "throbbing", "label": "Throbbing"}]}},
    {"key": "pain_pattern", "label": "Pattern", "required": false, "rule": {"kind": "select", "options": [{"value": "constant", "label": "Constant"}, {"value": "intermittent", "label": "Intermittent"}, {"value": "movement_related", "label": "Movement Related"}]}},
    {"key": "pain_notes", "label": "Notes", "required": false, "rule": {"kind": "text_area", "max_length": 2000}},
  ] },
  { title: "Neuro / GCS Chart", scope: "admission", fields: [
    {"key": "eye_opening", "label": "Eye Opening", "required": true, "rule": {"kind": "scale", "step": 1, "bounds": {"min": 1, "max": 4}}},
    {"key": "verbal_response", "label": "Verbal Response", "required": true, "rule": {"kind": "scale", "step": 1, "bounds": {"min": 1, "max": 5}}},
    {"key": "motor_response", "label": "Motor Response", "required": true, "rule": {"kind": "scale", "step": 1, "bounds": {"min": 1, "max": 6}}},
    {"key": "pupil_reactivity", "label": "Pupil Reactivity", "required": false, "rule": {"kind": "select", "options": [{"value": "both_brisk", "label": "Both Brisk"}, {"value": "sluggish", "label": "Sluggish"}, {"value": "fixed", "label": "Fixed"}]}},
    {"key": "total_gcs", "label": "Total GCS", "required": false, "rule": {"kind": "calculated", "terms": [{"field": "eye_opening", "subtract": false}, {"field": "verbal_response", "subtract": false}, {"field": "motor_response", "subtract": false}], "bounds": {}}},
  ] },
  { title: "Wound Body Map Chart", scope: "admission", fields: [
    {"key": "wound_location", "label": "Wound Location", "required": true, "rule": {"kind": "body_map"}},
    {"key": "wound_stage", "label": "Stage / Severity", "required": false, "rule": {"kind": "select", "options": [{"value": "stage_1", "label": "Stage 1"}, {"value": "stage_2", "label": "Stage 2"}, {"value": "stage_3", "label": "Stage 3"}, {"value": "stage_4", "label": "Stage 4"}, {"value": "unstageable", "label": "Unstageable"}]}},
    {"key": "wound_length_cm", "label": "Length", "required": false, "rule": {"kind": "numeric", "bounds": {"unit": "cm", "min": 0, "max": 100}}},
    {"key": "wound_width_cm", "label": "Width", "required": false, "rule": {"kind": "numeric", "bounds": {"unit": "cm", "min": 0, "max": 100}}},
    {"key": "drainage", "label": "Drainage", "required": false, "rule": {"kind": "select", "options": [{"value": "none", "label": "None"}, {"value": "serous", "label": "Serous"}, {"value": "purulent", "label": "Purulent"}, {"value": "bloody", "label": "Bloody"}]}},
    {"key": "wound_notes", "label": "Wound Notes", "required": false, "rule": {"kind": "text_area", "max_length": 2000}},
  ] },
  { title: "Generic Observation Chart", scope: "patient", fields: [
    {"key": "observation_value", "label": "Observation Value", "required": false, "rule": {"kind": "numeric", "bounds": {"unit": "units", "min": 0, "max": 9999}}},
    {"key": "observation_label", "label": "Observation Label", "required": false, "rule": {"kind": "text", "max_length": 200}},
    {"key": "observation_notes", "label": "Observation Notes", "required": false, "rule": {"kind": "text_area", "max_length": 2000}},
  ] },
];
