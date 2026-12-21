// Legacy clients send vitals as display strings ("120/80 mmHg", "65 kg", "36.8°C", "12.5 g/dl").
// These helpers convert in both directions. Parsing is strict: garbage is rejected, never guessed.

export function parseBloodPressure(text) {
  const m = /^\s*(\d{2,3})\s*\/\s*(\d{2,3})\s*(mmhg)?\s*$/i.exec(String(text ?? ""));
  return m ? { systolic: Number(m[1]), diastolic: Number(m[2]) } : null;
}

export function parseNumberWithUnit(text, unitPattern) {
  const m = new RegExp(`^\\s*(\\d{1,3}(?:\\.\\d{1,2})?)\\s*(?:${unitPattern})?\\s*\\)?\\s*$`, "i").exec(String(text ?? ""));
  return m ? Number(m[1]) : null;
}

export const parseWeightKg = (t) => parseNumberWithUnit(t, "kg|kgs|kkg");
export const parseTemperatureC = (t) => parseNumberWithUnit(t, "°c|c");
export const parseHemoglobin = (t) => parseNumberWithUnit(t, "g\\/dl");

export function formatVital(v) {
  return {
    bloodPressure: v.systolic != null && v.diastolic != null ? `${v.systolic}/${v.diastolic} mmHg` : "",
    weight: v.weightKg != null ? `${v.weightKg} kg` : "",
    temperature: v.temperatureC != null ? `${v.temperatureC}°C` : "",
    bloodLevel: v.hemoglobinGdl != null ? `${v.hemoglobinGdl} g/dl` : "",
  };
}

/** Latest known value of each metric across recent measurements (newest first). */
export function latestOverview(vitals) {
  const out = { bloodPressure: "", weight: "", temperature: "", bloodLevel: "", updatedAt: null };
  for (const v of vitals) {
    const f = formatVital(v);
    for (const key of ["bloodPressure", "weight", "temperature", "bloodLevel"]) {
      if (!out[key] && f[key]) out[key] = f[key];
    }
    if (!out.updatedAt) out.updatedAt = v.measuredAt;
  }
  return out;
}
