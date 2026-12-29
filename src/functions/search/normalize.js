// Search text in one shape: lower case, no diacritics ("Amazônia" matches
// "amazonia", "Łódź" matches "lodz"), one space between words, the design's
// narrow no-break spaces in frequencies treated as spaces.
const EXTRA = { ł: 'l', ß: 'ss', ø: 'o', æ: 'ae', œ: 'oe', đ: 'd', ı: 'i' };

export default function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[łßøæœđı]/g, ch => EXTRA[ch])
    .replace(/[\s  ]+/g, ' ')
    .trim();
}
