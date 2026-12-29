// Strona pomocy (/support): kontakt, pomoc z aplikacją, zwroty wpłat.
//
// The refund rules here restate section 11 of the terms of service; keep them
// in step with src/content/pl/termsOfService.js. English translation:
// src/content/en/support.js (must mirror this file block for block).
//
// Written impersonally or in the third person ("Usługodawca"), never "ja".
// Rendered by src/components/DocumentPage via ProseBlocks.
import { CONTACT_EMAIL, LEGAL_ENTITY, STATEMENT_DESCRIPTOR } from '../../const/site.js';

const MAIL = `[${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL})`;
const ADDRESS = `${LEGAL_ENTITY.street}, ${LEGAL_ENTITY.postalCode} ${LEGAL_ENTITY.city}`;

export const SUPPORT_PAGE = [
  {
    type: 'p',
    text: 'Pomoc w korzystaniu z aplikacji, zasady zwrotu wpłat i dane kontaktowe.',
  },

  { type: 'h2', id: 'kontakt', text: 'Kontakt' },
  {
    type: 'p',
    text: `Adres kontaktowy: ${MAIL}. Odpowiedzi są udzielane po polsku i po angielsku. Na reklamacje i prośby o zwrot odpowiedź przychodzi najpóźniej w ciągu 14 dni.`,
  },
  {
    type: 'p',
    text: `Serwis prowadzi ${LEGAL_ENTITY.name}, ${ADDRESS}, NIP ${LEGAL_ENTITY.nip}.`,
  },

  { type: 'h2', id: 'pomoc', text: 'Pomoc z aplikacją' },
  {
    type: 'ul',
    items: [
      '[Poradniki](/guides): łączenie przez USB i Bluetooth, strojenie, pamięć stacji, rozkład EiBi, instalacja i odzyskiwanie firmware\'u.',
      '[O aplikacji i FAQ](/about): wymagania i odpowiedzi na częste pytania.',
    ],
  },
  {
    type: 'p',
    text: 'Zgłaszając problem, warto podać: przeglądarkę i system, sposób połączenia (USB albo Bluetooth), wersję firmware\'u radia, kroki, po których pojawia się problem, i treść komunikatu o błędzie albo zrzut ekranu. Błędy samego firmware\'u radia należy zgłaszać autorom [projektu ATS Mini](https://github.com/esp32-si4732/ats-mini).',
  },

  { type: 'h2', id: 'wplaty', text: 'Wpłaty i zwroty' },
  {
    type: 'p',
    text: 'Wpłaty są przyjmowane przez Buy Me a Coffee, a płatności kartą obsługuje Stripe. Usługodawca nie ma dostępu do pełnego numeru karty.',
  },
  { type: 'h3', text: 'Zwrot wpłaty' },
  {
    type: 'ul',
    items: [
      'W ciągu 14 dni od wpłaty zwrot następuje bez podawania przyczyny.',
      'Wpłata w złej kwocie, zdublowana albo dokonana bez zgody posiadacza karty jest zwracana także później.',
    ],
  },
  {
    type: 'p',
    text: `Prośbę o zwrot należy wysłać na ${MAIL}, podając datę i kwotę wpłaty oraz imię lub pseudonim i adres e-mail użyte przy wpłacie. Zwrot jest zlecany w ciągu 14 dni od otrzymania prośby, na kartę lub rachunek, z którego zapłacono. Bank zwykle księguje go w ciągu 5–10 dni roboczych.`,
  },
  { type: 'h3', text: 'Nierozpoznana płatność' },
  {
    type: 'p',
    text: `Płatność zwykle widnieje na wyciągu jako ${STATEMENT_DESCRIPTOR}. W razie płatności, której posiadacz karty nie rozpoznaje, wystarczy napisać na adres kontaktowy. Płatność zostanie sprawdzona, a jeśli nie została dokonana przez posiadacza karty, zwrócona. Można też od razu skontaktować się ze swoim bankiem.`,
  },
  { type: 'h3', text: 'Konto w Buy Me a Coffee' },
  {
    type: 'p',
    text: 'W sprawach konta w Buy Me a Coffee, np. logowania, powiadomień czy wsparcia innych twórców, należy kontaktować się z [pomocą Buy Me a Coffee](https://help.buymeacoffee.com).',
  },

  { type: 'h2', id: 'dokumenty', text: 'Prywatność i regulamin' },
  {
    type: 'ul',
    items: [
      '[Polityka prywatności](/privacy-policy): jakie dane są przetwarzane i jakie prawa przysługują użytkownikom.',
      '[Regulamin](/terms-of-service): zasady korzystania z Serwisu, reklamacje i zgłaszanie nielegalnych treści.',
    ],
  },
];
