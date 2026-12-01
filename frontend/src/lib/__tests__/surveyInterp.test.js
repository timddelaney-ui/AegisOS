import { isValidSurvey, stationAt, surveyTD } from "../surveyInterp";

const stations = [
  { md_ft: 0, inc_deg: 0, azi_deg: 0, tvd_ft: 0, north_ft: 0, east_ft: 0 },
  { md_ft: 100, inc_deg: 45, azi_deg: 90, tvd_ft: 80, north_ft: 0, east_ft: 20 },
];

test("validates survey stations before geometry calculations", () => {
  expect(isValidSurvey({ survey_id: "well-1", stations })).toBe(true);
  expect(isValidSurvey({ stations: [stations[0], null] })).toBe(false);
  expect(isValidSurvey({ stations: [stations[0], { ...stations[1], md_ft: 0 }] })).toBe(false);
  expect(isValidSurvey({ stations: [stations[0], { ...stations[1], east_ft: Infinity }] })).toBe(false);
});

test("malformed cached stations produce no interpolation or invalid total depth", () => {
  expect(stationAt([stations[0], null], 50)).toBeNull();
  expect(surveyTD({ stations: [stations[0], { md_ft: NaN }] })).toBe(0);
});
