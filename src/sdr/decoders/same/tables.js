// App code (not a port).
// 47 CFR § 11.31 (10-1-23 edition), paragraphs (d), (e) and (f): the originator
// codes, the event codes and the state numbers of EAS headers. The names stay
// in English on purpose: they are the service's own vocabulary.
export const ORIGINATORS = Object.freeze({
  EAS: 'EAS Participant',
  CIV: 'Civil authorities',
  WXR: 'National Weather Service',
  PEP: 'United States Government',
});

export const EVENTS = Object.freeze({
  EAN: 'National Emergency Message', NPT: 'Nationwide Test', RMT: 'Required Monthly Test', RWT: 'Required Weekly Test',
  ADR: 'Administrative Message', AVW: 'Avalanche Warning', AVA: 'Avalanche Watch', BZW: 'Blizzard Warning', BLU: 'Blue Alert',
  CAE: 'Child Abduction Emergency', CDW: 'Civil Danger Warning', CEM: 'Civil Emergency Message', CFW: 'Coastal Flood Warning',
  CFA: 'Coastal Flood Watch', DSW: 'Dust Storm Warning', EQW: 'Earthquake Warning', EVI: 'Evacuation Immediate',
  EWW: 'Extreme Wind Warning', FRW: 'Fire Warning', FFW: 'Flash Flood Warning', FFA: 'Flash Flood Watch', FFS: 'Flash Flood Statement',
  FLW: 'Flood Warning', FLA: 'Flood Watch', FLS: 'Flood Statement', HMW: 'Hazardous Materials Warning', HWW: 'High Wind Warning',
  HWA: 'High Wind Watch', HUW: 'Hurricane Warning', HUA: 'Hurricane Watch', HLS: 'Hurricane Statement', LEW: 'Law Enforcement Warning',
  LAE: 'Local Area Emergency', NMN: 'Network Message Notification', TOE: '911 Telephone Outage Emergency', NUW: 'Nuclear Power Plant Warning',
  DMO: 'Practice/Demo Warning', RHW: 'Radiological Hazard Warning', SVR: 'Severe Thunderstorm Warning', SVA: 'Severe Thunderstorm Watch',
  SVS: 'Severe Weather Statement', SPW: 'Shelter in Place Warning', SMW: 'Special Marine Warning', SPS: 'Special Weather Statement',
  SSA: 'Storm Surge Watch', SSW: 'Storm Surge Warning', TOR: 'Tornado Warning', TOA: 'Tornado Watch', TRW: 'Tropical Storm Warning',
  TRA: 'Tropical Storm Watch', TSW: 'Tsunami Warning', TSA: 'Tsunami Watch', VOW: 'Volcano Warning', WSW: 'Winter Storm Warning', WSA: 'Winter Storm Watch',
});

export const STATES = Object.freeze({
  '01': 'AL', '02': 'AK', '04': 'AZ', '05': 'AR', '06': 'CA', '08': 'CO', '09': 'CT', 10: 'DE', 11: 'DC', 12: 'FL', 13: 'GA', 15: 'HI',
  16: 'ID', 17: 'IL', 18: 'IN', 19: 'IA', 20: 'KS', 21: 'KY', 22: 'LA', 23: 'ME', 24: 'MD', 25: 'MA', 26: 'MI', 27: 'MN', 28: 'MS',
  29: 'MO', 30: 'MT', 31: 'NE', 32: 'NV', 33: 'NH', 34: 'NJ', 35: 'NM', 36: 'NY', 37: 'NC', 38: 'ND', 39: 'OH', 40: 'OK', 41: 'OR',
  42: 'PA', 44: 'RI', 45: 'SC', 46: 'SD', 47: 'TN', 48: 'TX', 49: 'UT', 50: 'VT', 51: 'VA', 53: 'WA', 54: 'WV', 55: 'WI', 56: 'WY',
  60: 'AS', 66: 'GU', 69: 'MP', 72: 'PR', 78: 'VI',
});
