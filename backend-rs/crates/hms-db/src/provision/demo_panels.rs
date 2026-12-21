//! Fictional measurements for both the authored and volume demos. Mixed-unit
//! reports carry units on their individual readings, never on the whole report.
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub(super) enum LabValue {
    Single(String),
    Blood {
        hb: f64,
        rbc: f64,
        mcv: f64,
        rdw: f64,
        platelets: i32,
        mpv: f64,
        // Absolute counts in the order printed below.
        differential: [f64; 5],
    },
    Liver {
        alt: i32,
        ast: i32,
        alp: i32,
        ggt: i32,
        bilirubin: i32,
        direct: i32,
        albumin: i32,
        globulin: i32,
    },
    Renal {
        sodium: i32,
        potassium: f64,
        chloride: i32,
        bicarbonate: i32,
        urea: f64,
        creatinine: i32,
        calcium: f64,
        phosphate: f64,
    },
}

impl LabValue {
    pub(super) fn report(&self, code: &str) -> anyhow::Result<String> {
        match (code, self) {
            ("FBC", Self::Blood { hb, rbc, mcv, rdw, platelets, mpv, differential }) => {
                let wbc = differential.iter().sum::<f64>();
                let hct = rbc * mcv / 10.;
                anyhow::ensure!(wbc > 0. && hct > 0. && *rbc > 0., "invalid demo blood count");
                let mch = hb * 10. / rbc;
                let mchc = hb * 100. / hct;
                let mut text = format!(
                    "Hb {hb:.1} g/dL, WBC {wbc:.2} ×10⁹/L, Platelets {platelets} ×10⁹/L, RBC {rbc:.2} ×10¹²/L, Haematocrit {hct:.1} %, MCV {mcv:.1} fL, MCH {mch:.1} pg, MCHC {mchc:.1} g/dL, RDW {rdw:.1} %, MPV {mpv:.1} fL"
                );
                for (name, count) in ["Neutrophils", "Lymphocytes", "Monocytes", "Eosinophils", "Basophils"].iter().zip(differential) {
                    let percent = count * 100. / wbc;
                    text.push_str(&format!(", {name} {count:.2} ×10⁹/L, {name} (%): {percent:.1} %"));
                }
                Ok(text)
            }
            ("LFT", Self::Liver { alt, ast, alp, ggt, bilirubin, direct, albumin, globulin }) => {
                let total = albumin + globulin;
                Ok(format!("ALT {alt} U/L, AST {ast} U/L, ALP {alp} U/L, Total bilirubin: {bilirubin} µmol/L, Direct bilirubin: {direct} µmol/L, GGT {ggt} U/L, Albumin {albumin} g/L, Globulin {globulin} g/L, Total protein: {total} g/L"))
            }
            ("U&E", Self::Renal { sodium, potassium, chloride, bicarbonate, urea, creatinine, calcium, phosphate }) =>
                Ok(format!("Sodium {sodium} mmol/L, Potassium {potassium:.1} mmol/L, Urea {urea:.1} mmol/L, Creatinine {creatinine} µmol/L, Chloride {chloride} mmol/L, Bicarbonate {bicarbonate} mmol/L, Calcium {calcium:.2} mmol/L, Phosphate {phosphate:.2} mmol/L")),
            ("FBC" | "LFT" | "U&E", _) => anyhow::bail!("wrong demo panel format"),
            (_, Self::Single(value)) => Ok(value.clone()),
            _ => anyhow::bail!("wrong demo lab code"),
        }
    }
}

// Keep standalone creatinine and the renal report consistent within a draw.
pub(super) fn generated(code: &str, seed: i32) -> String {
    let n = |period| seed.rem_euclid(period);
    let fraction = |period| f64::from(n(period)) / 100.;
    let panel = match code {
        "FBC" => LabValue::Blood {
            hb: 11.0 + fraction(42) * 10.,
            rbc: 4.0 + fraction(42) * 3.,
            mcv: 84. + f64::from(n(7)),
            rdw: 12.0 + fraction(28) * 10.,
            platelets: 192 + n(148),
            mpv: 8.5 + fraction(26) * 10.,
            differential: [
                2.8 + fraction(310),
                1.4 + fraction(150),
                0.35 + fraction(44),
                0.08 + fraction(27),
                0.02 + fraction(6),
            ],
        },
        "LFT" => LabValue::Liver {
            alt: 16 + n(37),
            ast: 17 + n(24),
            alp: 63 + n(61),
            ggt: 18 + n(40),
            bilirubin: 6 + n(14),
            direct: 1 + n(5),
            albumin: 36 + n(11),
            globulin: 25 + n(10),
        },
        "U&E" => LabValue::Renal {
            sodium: 136 + n(9),
            potassium: 3.6 + fraction(14) * 10.,
            chloride: 98 + n(10),
            bicarbonate: 22 + n(7),
            urea: 3.4 + fraction(53) * 10.,
            creatinine: 70 + n(90),
            calcium: 2.18 + fraction(32),
            phosphate: 0.83 + fraction(55),
        },
        _ => unreachable!("only demo panels are generated"),
    };
    panel.report(code).expect("valid synthetic panel")
}
