// Polityka prywatności (/privacy-policy).
//
// THE POLISH TEXT IS BINDING (ustawa o języku polskim art. 7–8);
// src/content/en/privacyPolicy.js is its translation and must say the same
// thing, block for block (scripts/test-integrations.mjs checks the shape).
// Change both together and bump LEGAL_UPDATED in src/const/site.js on any
// material change.
//
// Written in the third person ("Administrator"), never "ja". Every factual
// claim was checked against the code on 2026-09-17 (storage keys again on
// 2026-09-27; section 3.10, the remote bridge, against src/bridge/server/
// roomCore.js, BridgeRoom.js and protocol.js on 2026-10-02, its numbers
// pinned in scripts/test-integrations.mjs; its Cloudflare periods against
// Cloudflare's Workers Logs and Realtime TURN docs and its DPA on
// 2026-10-04; sections 3.2 and 3.11-3.13, the analytics after consent, the
// consent log and the reports, against src/analytics, src/consent, src/reporting,
// src/app/api/{consent,client-error,report} and migrations/{consent,reports} on
// 2026-11-04): cookie and storage keys,
// the third-party origins the browser contacts, what /api/weather forwards,
// what POST /api/heard and the BMC webhook store, retention and validation
// rules. When one of those changes, this file is out of date.
//
// Rendered by src/components/DocumentPage via ProseBlocks; `h2` blocks with an
// `id` build the table of contents. Relative imports keep the module loadable
// from plain-Node scripts.
import { CONTACT_EMAIL, LEGAL_ENTITY } from '../../const/site.js';

const MAIL = `[${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL})`;
const ADDRESS = `${LEGAL_ENTITY.street}, ${LEGAL_ENTITY.postalCode} ${LEGAL_ENTITY.city}`;

export const PRIVACY_POLICY = [
  {
    type: 'p',
    text: 'Niniejsza polityka opisuje, jakie dane osobowe są przetwarzane w związku z serwisem atsminiradio.com (w tym aplikacją ATS Mini Controller) oraz dobrowolnym wsparciem przez Buy Me a Coffee: w jakim celu, na jakiej podstawie i jak długo, komu są przekazywane i jakie prawa przysługują osobom, których dotyczą.',
  },

  { type: 'h2', id: 'administrator', text: '1. Administrator danych' },
  {
    type: 'p',
    text: `Administratorem danych osobowych jest ${LEGAL_ENTITY.owner}, prowadzący działalność gospodarczą pod firmą ${LEGAL_ENTITY.name}, ${ADDRESS}, NIP ${LEGAL_ENTITY.nip} (dalej „Administrator”).`,
  },
  {
    type: 'p',
    text: `Kontakt w sprawach dotyczących danych osobowych: ${MAIL}.`,
  },

  { type: 'h2', id: 'w-skrocie', text: '2. W skrócie' },
  {
    type: 'ul',
    items: [
      'W Serwisie nie ma kont, logowania ani formularzy. Analityka (Google Analytics) włącza się tylko za zgodą użytkownika, którą można w każdej chwili cofnąć w ustawieniach cookie. Serwis nie używa plików cookie reklamowych i nie tworzy profili reklamowych.',
      'Połączenie z radiem przez USB i Bluetooth, dźwięk, odbierane sygnały radiowe i ich zdekodowana treść, dziennik nasłuchu i ustawienia aplikacji zostają na urządzeniu użytkownika. Dźwięk i odczyty radia trafiają do przeglądarek innych osób tylko wtedy, gdy użytkownik udostępni im radio (punkt 3.10).',
      'Serwis działa na infrastrukturze Cloudflare, która przy każdym żądaniu przetwarza m.in. adres IP użytkownika.',
      'Raport o problemie trafia do Administratora tylko po kliknięciu „Wyślij raport”, po pokazaniu użytkownikowi jego pełnej treści.',
      'Niektóre funkcje (np. spoty PSK Reporter) łączą się bezpośrednio z usługami innych firm. Opisuje je punkt 4.',
      'Przy wsparciu projektu przez Buy Me a Coffee Administrator otrzymuje dane potrzebne do obsługi wpłaty i rozliczeń.',
    ],
  },

  { type: 'h2', id: 'dane', text: '3. Jakie dane są przetwarzane, w jakim celu i jak długo' },

  { type: 'h3', text: '3.1. Wyświetlanie Serwisu i bezpieczeństwo' },
  {
    type: 'p',
    text: 'Gdy użytkownik otwiera stronę albo aplikacja pobiera dane z serwera, żądanie obsługuje w imieniu Administratora Cloudflare. Przetwarzane są wtedy: adres IP, data i godzina, adres żądanej strony, nagłówki wysyłane przez przeglądarkę (np. rodzaj przeglądarki i systemu, preferowany język) oraz kraj ustalony na podstawie adresu IP.',
  },
  {
    type: 'ul',
    items: [
      '**Cel:** wyświetlenie Serwisu, ochrona przed atakami i nadużyciami (np. filtrowanie ruchu, limity liczby żądań i ograniczenie dostępu do strony „Sponsorzy” z niektórych krajów), wykrywanie i usuwanie błędów.',
      '**Podstawa:** art. 6 ust. 1 lit. f RODO, czyli prawnie uzasadniony interes Administratora polegający na udostępnianiu Serwisu i zapewnieniu jego bezpieczeństwa.',
      '**Okres:** rejestrowanie wywołań aplikacji serwerowej jest wyłączone, więc adresy żądań, nagłówki i adresy IP nie trafiają do jej logów. Zapisy aplikacji serwerowej (Cloudflare Workers Logs) są przechowywane do 3 dni i obejmują tylko to, co aplikacja zapisuje sama: wyniki zadań cyklicznych, błędy niektórych tras i, po zgodzie na analitykę, zgłoszenia błędów (punkt 3.11). Dane techniczne i zdarzenia bezpieczeństwa, które Cloudflare przetwarza przy obsłudze żądań, w tym adres IP, Cloudflare przechowuje przez okres przewidziany w swoich zasadach dla planu, z którego korzysta Administrator.',
    ],
  },

  { type: 'h3', text: '3.2. Analityka (Google Analytics 4, tylko za zgodą)' },
  {
    type: 'p',
    text: 'Serwis może korzystać z Google Analytics 4, ale dopiero wtedy, gdy użytkownik zezwoli na analitykę w ustawieniach cookie (baner przy pierwszej wizycie albo odnośnik „Ustawienia cookie” w stopce). Bez zgody przeglądarka nie ładuje skryptu Google Analytics i niczego do Google nie wysyła. Po zgodzie przeglądarka pobiera skrypt z serwerów Google, które poznają wtedy adres IP użytkownika, a Google Ireland Limited przetwarza zbierane dane w imieniu Administratora.',
  },
  {
    type: 'p',
    text: 'Po zgodzie Google Analytics zapisuje w przeglądarce pliki cookie odróżniające wizyty, ważne do 13 miesięcy. Aplikacja wysyła wtedy do Google informacje o tym, jak Serwis jest używany: odsłony stron (adres bez części po znakach „?” i „#”), użycie funkcji, przebieg połączenia z radiem (rodzaj połączenia, rodzinę odbiornika (ATS Mini albo RTL-SDR), wynik, krótki kod błędu, czas trwania, model odbiornika, dla RTL-SDR model tunera i chipu, oraz kod producenta i produktu USB (VID/PID) wybranego urządzenia), miejsca, w których użytkownicy utykają (porzucone kroki i szybkie, powtarzane kliknięcia, opisane rodzajem elementu, nigdy jego treścią), błędy techniczne (rodzaj i krótki kod), kliknięcia w linki do produktów w dziale „Akcesoria” oraz otwarcie i wysłanie raportu o problemie. Skrypt Google zbiera też własne dane o wizycie, przeglądarce i urządzeniu, na zasadach Google. Do Google nigdy nie trafiają częstotliwości, stacje, znaki wywoławcze, wpisy dziennika nasłuchu, tekst z odbiornika, numer seryjny odbiornika RTL-SDR, nazwy plików IQ ani treść odczytana przez dekodery. Google Signals i personalizacja reklam są wyłączone, a Administrator nie tworzy profili reklamowych.',
  },
  {
    type: 'ul',
    items: [
      '**Cel:** sprawdzanie, które funkcje są używane, jak przebiega łączenie z radiem i gdzie występują błędy, żeby wiedzieć, co poprawiać w pierwszej kolejności, oraz które strony i linki do produktów są klikane.',
      '**Podstawa:** zgoda użytkownika, art. 6 ust. 1 lit. a RODO. Zapisanie plików cookie na urządzeniu i dostęp do nich wymagają zgody na podstawie art. 399 ustawy z dnia 12 lipca 2024 r. – Prawo komunikacji elektronicznej. Zgodę można w każdej chwili cofnąć w ustawieniach cookie. Skrypt przestaje wtedy zbierać dane, a jego pliki cookie są usuwane z przeglądarki. Cofnięcie zgody nie wpływa na zgodność z prawem przetwarzania dokonanego przed jej cofnięciem. Serwis działa tak samo z analityką i bez niej.',
      '**Okres:** pliki cookie do 13 miesięcy, a dane zdarzeń w Google Analytics 14 miesięcy od zebrania, po czym Google je usuwa.',
      '**Odbiorca i przekazanie poza EOG:** Google Ireland Limited, z możliwością przekazania danych do Stanów Zjednoczonych (punkt 6).',
    ],
  },

  { type: 'h3', text: '3.3. Kontakt e-mail' },
  {
    type: 'p',
    text: `W przypadku wiadomości e-mail przetwarzane są: adres e-mail nadawcy, imię lub nazwa, jeśli zostały podane, treść wiadomości i inne dane, które nadawca sam przekaże. Wiadomości wysłane na ${CONTACT_EMAIL} Cloudflare Email Routing przekazuje, bez ich przechowywania, do skrzynki Administratora w usłudze Gmail, którą świadczy Google Ireland Limited.`,
  },
  {
    type: 'ul',
    items: [
      '**Cel:** odpowiedź i prowadzenie korespondencji, a gdy wiadomość to reklamacja, prośba o zwrot wpłaty albo zgłoszenie nielegalnej treści, także jej rozpatrzenie.',
      '**Podstawa:** art. 6 ust. 1 lit. f RODO, czyli prawnie uzasadniony interes Administratora polegający na kontakcie z osobami, które do niego piszą. Przy zgłoszeniach nielegalnych treści: art. 6 ust. 1 lit. c RODO w związku z art. 16 rozporządzenia (UE) 2022/2065 (akt o usługach cyfrowych).',
      '**Okres:** do załatwienia sprawy, a potem do upływu terminu przedawnienia roszczeń, które mogą z nią być związane.',
    ],
  },

  { type: 'h3', text: '3.4. Kanał „Ostatnio słyszane”' },
  {
    type: 'p',
    text: 'Dziennik nasłuchu jest zapisywany wyłącznie w przeglądarce użytkownika. Jeśli użytkownik włączy w nim udostępnianie albo opublikuje pojedynczy wpis, aplikacja wysyła na serwer: czas odbioru (UTC), częstotliwość, emisję, poziom sygnału (RSSI i SNR), nazwę stacji i sześcioznakowy lokator Maidenhead lokalizacji użytkownika (prostokąt o bokach rzędu kilku kilometrów).',
  },
  {
    type: 'p',
    text: 'Do wpisu nie jest dołączany adres IP, identyfikator urządzenia ani dane konta, bo kont w Serwisie nie ma. Samo żądanie jest obsługiwane jak każde inne (punkt 3.1). Nazwa stacji jest zapisywana tylko wtedy, gdy pasuje do publicznego wykazu EiBi. Publicznie widać wpis z lokatorem skróconym do czterech znaków, czyli obszarem około 150 × 110 km. Pełnego lokatora nie pokazuje żadna strona ani odpowiedź API.',
  },
  {
    type: 'ul',
    items: [
      '**Cel:** prowadzenie publicznego kanału odbiorów i opublikowanie wpisu, o które prosi użytkownik.',
      '**Podstawa:** art. 6 ust. 1 lit. b RODO, czyli wykonanie umowy o świadczenie usługi drogą elektroniczną na żądanie użytkownika.',
      '**Okres:** 30 dni od czasu odbioru. Starsze wpisy są usuwane automatycznie co 6 godzin. Usunięty wpis może jeszcze przez 7 dni pozostawać w automatycznej historii zmian bazy danych Cloudflare (D1 Time Travel), która służy do odtwarzania bazy po awarii.',
    ],
  },
  {
    type: 'p',
    text: 'Wpis nie zawiera niczego, co pozwalałoby Administratorowi ustalić, kto go dodał (art. 11 RODO). Wpis wskazany przez użytkownika, na przykład przez podanie jego czasu i częstotliwości, zostanie usunięty na jego prośbę.',
  },

  { type: 'h3', text: '3.5. Dobrowolne wsparcie przez Buy Me a Coffee' },
  {
    type: 'p',
    text: 'Wpłaty są przyjmowane przez serwis Buy Me a Coffee, a płatności obsługuje Stripe. Użytkownik podaje swoje dane bezpośrednio tym firmom. Od Buy Me a Coffee Administrator otrzymuje: imię lub pseudonim podany przy wpłacie, adres e-mail, wiadomość (jeśli została dodana), kwotę, walutę, datę, kraj, identyfikator transakcji i ustawienie widoczności wpłaty. W panelu Stripe Administrator ma dostęp do danych potrzebnych do obsługi płatności i oceny ryzyka nadużyć, m.in. rodzaju karty, kraju jej wydania, ostatnich czterech cyfr numeru oraz adresu IP i kraju, z którego zapłacono. Podczas płatności Stripe zbiera też informacje o urządzeniu i przeglądarce, które pomagają wykrywać oszustwa. Administrator nie ma dostępu do pełnego numeru karty.',
  },
  {
    type: 'ul',
    items: [
      '**Przyjęcie i obsługa wpłaty, w tym zwroty i reklamacje.** Podstawa: art. 6 ust. 1 lit. b RODO, czyli wykonanie umowy, której stroną jest użytkownik. Okres: do zakończenia obsługi wpłaty, a potem jak w dwóch kolejnych punktach.',
      '**Rozliczenia podatkowe i księgowe.** Podstawa: art. 6 ust. 1 lit. c RODO, czyli obowiązki wynikające z przepisów podatkowych. Okres: przez czas wymagany tymi przepisami, co do zasady 5 lat od końca roku kalendarzowego, w którym upłynął termin płatności podatku.',
      '**Zapobieganie nadużyciom (np. płatnościom kradzionymi kartami) oraz obsługa sporów i obciążeń zwrotnych (chargeback).** Podstawa: art. 6 ust. 1 lit. f RODO, czyli prawnie uzasadniony interes Administratora polegający na ochronie przed oszustwami oraz na dochodzeniu roszczeń lub obronie przed nimi. Okres: do zakończenia sporu, a potem do upływu terminu przedawnienia roszczeń.',
    ],
  },
  {
    type: 'p',
    text: 'Buy Me a Coffee (Publisherr Inc, USA) przetwarza dane użytkownika jako odrębny administrator, na zasadach opisanych w swojej [polityce prywatności](https://buymeacoffee.com/privacy-policy). Stripe przetwarza dane płatności częściowo w imieniu Administratora, a częściowo, np. w celu zapobiegania oszustwom i praniu pieniędzy, jako odrębny administrator. Szczegóły opisuje [polityka prywatności Stripe](https://stripe.com/privacy).',
  },

  { type: 'h3', text: '3.6. Anonimowy licznik wsparcia' },
  {
    type: 'p',
    text: 'Po każdej wpłacie Buy Me a Coffee wysyła do serwera Administratora powiadomienie (webhook) z danymi wpłaty, w tym z imieniem, adresem e-mail i wiadomością wspierającego. Serwer nie zapisuje tych danych. Zapisuje tylko identyfikator płatności w Buy Me a Coffee, kwotę, walutę, datę i informację o zwrocie. Na stronie „Sponsorzy” publikowana jest suma i liczba wpłat z ostatnich 30 dni oraz dzień i kwota każdej z nich, bez żadnych informacji o wspierających.',
  },
  {
    type: 'ul',
    items: [
      '**Cel:** anonimowe podsumowanie wsparcia na stronie „Sponsorzy”.',
      '**Podstawa:** art. 6 ust. 1 lit. f RODO, czyli prawnie uzasadniony interes Administratora polegający na pokazaniu, jak projekt jest wspierany.',
      '**Okres:** zapisane dane są usuwane automatycznie po 30 dniach.',
    ],
  },

  { type: 'h3', text: '3.7. Dane zapisywane na urządzeniu użytkownika' },
  {
    type: 'p',
    text: 'Serwis zapisuje w przeglądarce to, czego potrzebują używane funkcje, a za zgodą na analitykę także pliki cookie Google Analytics. Te dane nie są wysyłane do Administratora, poza przypadkami opisanymi w punktach 3.4, 3.11 do 3.13 i 4.',
  },
  {
    type: 'dl',
    items: [
      { term: 'Plik cookie języka', desc: 'Zapamiętuje wersję językową Serwisu. Znika po zamknięciu przeglądarki.' },
      {
        term: 'Ustawienia aplikacji (pamięć lokalna)',
        desc: 'Ustawienia aplikacji: sposób połączenia, widok, jasny lub ciemny wygląd, ostatnio strojone częstotliwości, skróty klawiszowe, zamknięte podpowiedzi i ukryta karta wsparcia, zwinięcie panelu radia, alerty ulubionych stacji, udostępnianie nasłuchów, rozpoznany firmware radia i zapisana lokalizacja. Zostają do czasu usunięcia przez użytkownika.',
      },
      {
        term: 'Wybór w ustawieniach cookie (pamięć lokalna)',
        desc: 'Wybór z ustawień cookie: czy analityka jest włączona, dostawcy, na których użytkownik się zgodził, identyfikator zgody (po pierwszej zgodzie), data wyboru i wersja informacji. Zgoda obowiązuje do czasu zmiany. Odmowa jest zapamiętana przez 6 miesięcy, po czym baner pyta ponownie.',
      },
      {
        term: 'Zmiany zgody czekające na zapisanie (pamięć lokalna)',
        desc: 'Zmiany zgody, które nie trafiły jeszcze do dziennika zgód (punkt 3.12). Czekają na ponowną próbę przy następnej wizycie, najwyżej 20 wpisów, i znikają po zapisaniu w dzienniku.',
      },
      {
        term: 'Pliki cookie Google Analytics',
        desc: 'Ustawiane tylko po zgodzie na analitykę (punkt 3.2). Ważne 13 miesięcy. Usuwane po cofnięciu zgody.',
      },
      {
        term: 'Rodzina odbiornika (pamięć lokalna)',
        desc: 'Rodzina odbiornika, którą pokazuje Kontroler (ATS Mini lub RTL-SDR). Zostaje do czasu usunięcia przez użytkownika.',
      },
      {
        term: 'Odbiorniki RTL-SDR używane wcześniej (pamięć lokalna)',
        desc: 'Dla używanych wcześniej odbiorników RTL-SDR (do 8): identyfikatory USB producenta i produktu, numer seryjny, nazwa, typ tunera i data ostatniego użycia, aby Kontroler mógł zaproponować odbiornik ponownie. Nie są zapisywane żadne próbki sygnału. Zostaje do czasu usunięcia przez użytkownika.',
      },
      {
        term: 'Ustawienia RTL-SDR (pamięć lokalna)',
        desc: 'Ustawienia odbiornika RTL-SDR zapamiętane osobno dla każdego odbiornika (rozpoznawanego po identyfikatorach USB i numerze seryjnym), pamięci strojenia (VFO), zakładki, ostatnio strojone częstotliwości, zapisane zestawy ustawień odbiornika (wyłącznie nazwy i ustawienia), preferencje nagrywania, zaplanowane nagrania, ustawienia skanera i częstotliwości wykluczone przez użytkownika ze skanowania, a także lokator odbiornika dla mapy dekoderów oraz informacja, czy użytkownik potwierdził komunikat dekoderów. Ponadto elementy orbitalne satelitów (tekst TLE, dane publiczne) wklejone lub pobrane przez użytkownika do przewidywania przelotów satelitów, wraz z czasem ich zapisania, a w przypadku pobrania także numery katalogowe satelitów i czas pobrania. Po uruchomieniu przez użytkownika funkcji „Pomiar filtra tunera” dla danego odbiornika także zmierzona tabela filtra tunera tego odbiornika i krótki odcisk jego pamięci EEPROM (pierwsze 16 znaków szesnastkowych skrótu SHA-256, używany wyłącznie do stosowania tabeli do tego samego odbiornika; sama zawartość pamięci EEPROM nie jest zapisywana). Stan zasilania bias-T nie jest zapisywany; zapisywany jest tylko wybór użytkownika, by nie pytać o to ponownie dla danego odbiornika. Zostaje do czasu usunięcia przez użytkownika.',
      },
      { term: 'Rozkład stacji (IndexedDB)', desc: 'Kopia rozkładu stacji EiBi do pracy bez sieci. Zostaje do usunięcia albo odświeżenia rozkładu.' },
      { term: 'Dziennik nasłuchu (IndexedDB)', desc: 'Dziennik nasłuchu z notatkami użytkownika. Zostaje do czasu usunięcia przez użytkownika.' },
      { term: 'Ulubione stacje (IndexedDB)', desc: 'Ulubione stacje. Zostają do czasu usunięcia przez użytkownika.' },
      {
        term: 'Kopie Serwisu do pracy bez sieci (pamięć podręczna service workera)',
        desc: 'Kopie plików i odwiedzonych stron do szybszego ładowania i pracy bez sieci. Zostają do aktualizacji Serwisu albo do usunięcia.',
      },
    ],
  },
  {
    type: 'p',
    text: 'Dane z tej listy z wyjątkiem plików cookie Google Analytics są niezbędne do świadczenia usług, o które prosi użytkownik, dlatego nie wymagają zgody (art. 399 ust. 3 ustawy z dnia 12 lipca 2024 r. – Prawo komunikacji elektronicznej). Pliki cookie Google Analytics wymagają zgody (punkt 3.2). Oprócz nich Cloudflare może ustawić własne pliki cookie niezbędne do bezpieczeństwa; nie służą one śledzeniu. Użytkownik może w każdej chwili usunąć te dane w ustawieniach przeglądarki (np. opcją usunięcia danych witryny) albo zablokować zapisywanie plików cookie. Serwis będzie wtedy działał, ale nie zapamięta ustawień ani wyboru z ustawień cookie, więc baner zapyta ponownie.',
  },

  { type: 'h3', text: '3.8. Lokalizacja' },
  {
    type: 'p',
    text: 'Pogoda, sortowanie stacji według odległości, spoty PSK Reporter i dziennik nasłuchu korzystają z lokalizacji użytkownika. Można ją wpisać ręcznie albo pozwolić przeglądarce ją wykryć. Przeglądarka zawsze pyta wtedy o zgodę. Wykryte współrzędne są zaokrąglane do dwóch miejsc po przecinku (około 1 km) i zapisywane w pamięci lokalnej przeglądarki. Lokalizacja opuszcza urządzenie tylko w sytuacjach opisanych w punktach 3.4 i 4. W trybie RTL-SDR sekcja Lotnictwo używa lokalizacji wyłącznie w przeglądarce, aby znaleźć najbliższe lotniska; nie jest ona zapisywana ani wysyłana. W tym celu aplikacja pobiera listy lotnisk z obszarów 20° × 30° położonych w promieniu około 250 km od tej lokalizacji, więc te żądania mogą wskazywać lokalizację z dokładnością do kilkuset kilometrów. W trybie RTL-SDR mapa dekoderów korzysta z lokatora odbiornika ustawionego przez użytkownika: wpisanego ręcznie albo wykrytego przez przeglądarkę i zaokrąglonego do sześcioznakowego lokatora Maidenhead (prostokąt o bokach rzędu kilku kilometrów). Zapisywany jest wyłącznie lokator, w pamięci lokalnej przeglądarki; służy on tylko w przeglądarce, do rysowania mapy i przewidywania przelotów satelitów, i nigdy nie jest wysyłany. Dekoder VOR używa tego samego lokatora, wyłącznie w przeglądarce, aby znaleźć pobliskie radiopomoce nawigacyjne. W tym celu aplikacja pobiera z tego Serwisu listy radiopomocy z obszarów 20° × 30° położonych w promieniu około 300 km od lokatora, więc te żądania mogą wskazywać lokalizację z dokładnością do kilkuset kilometrów; bez lokatora niczego nie pobiera. Dekoder ADS-B używa tego lokatora w ten sam sposób, aby oznaczyć samoloty w pobliżu lotnisk: pobiera z tego Serwisu listy lotnisk z obszarów 20° × 30° położonych w promieniu około 600 km od lokatora, więc i te żądania mogą wskazywać lokalizację z dokładnością do kilkuset kilometrów; bez lokatora niczego nie pobiera.',
  },

  { type: 'h3', text: '3.9. Radio, dźwięk i asystenci AI' },
  {
    type: 'p',
    text: 'Komunikacja z odbiornikiem przez USB i Bluetooth odbywa się wyłącznie między przeglądarką a radiem. Dźwięk jest przetwarzany na urządzeniu użytkownika i opuszcza je tylko wtedy, gdy użytkownik udostępnia radio (punkt 3.10). Nagrania, zrzuty ekranu, eksporty dziennika i kopie zapasowe firmware\'u zapisują się jako pliki na komputerze użytkownika. W trybie RTL-SDR użytkownik może otworzyć nagranie IQ ze swojego urządzenia; jest ono odczytywane wyłącznie w przeglądarce i nie jest wysyłane ani zapisywane przez aplikację. Jeśli przeglądarka obsługuje WebMCP, aplikacja udostępnia wbudowanemu w nią asystentowi AI narzędzia do odczytu stanu radia, pamięci stacji i zrzutów ekranu. Co asystent zrobi z tymi danymi, zależy od jego dostawcy.',
  },

  { type: 'h3', text: '3.10. Udostępnianie radia innym osobom' },
  {
    type: 'p',
    text: 'Użytkownik aplikacji na komputerze może udostępnić swoje radio zaproszonym przez siebie osobom, przekazując im link ważny przez jedną sesję udostępniania oraz hasło. Dźwięk radia, jego odczyty (np. częstotliwość, emisja i poziom sygnału) oraz, jeśli udostępniający na to pozwoli, polecenia strojenia są wtedy przesyłane w postaci zaszyfrowanej (WebRTC) bezpośrednio między przeglądarką udostępniającego a przeglądarką każdej z tych osób albo, gdy bezpośrednie połączenie nie jest możliwe, przez serwer pośredniczący Cloudflare (Cloudflare Realtime TURN), który przekazuje je dalej bez możliwości ich odczytania. Ani serwer Administratora, ani serwer pośredniczący ich nie nagrywa i nie przechowuje. Hasło jest sprawdzane między dwiema przeglądarkami (protokół CPace) i nigdy nie trafia na serwer.',
  },
  {
    type: 'p',
    text: 'Przy udostępnianiu przetwarzane są: losowy identyfikator sesji zawarty w linku, czasy połączeń przeglądarek z serwerem Administratora oraz adresy IP i porty przeglądarek. Aby przeglądarki mogły się połączyć, serwer Administratora (obiekt Cloudflare Durable Object) przekazuje między nimi ich adresy, nie zapisując ich. Przeglądarka udostępniającego i przeglądarka każdej zaproszonej osoby, która dołączy, widzą nawzajem swoje adresy IP, jak przy każdym bezpośrednim połączeniu, a przeglądarka udostępniającego może ujawnić także swoje adresy w sieci lokalnej. Adresy IP przetwarza również Cloudflare jako podmiot przetwarzający dane w imieniu Administratora: przy obsłudze żądań kierowanych do serwera Administratora, tak jak każdego innego żądania (punkt 3.1), oraz w serwerze pośredniczącym, gdy połączenie przez niego przechodzi, co często zdarza się w sieciach komórkowych. Serwer pośredniczący przetwarza przy tym także ilość przesłanych danych.',
  },
  {
    type: 'p',
    text: 'Podczas sesji serwer Administratora przechowuje identyfikator sesji, skrót losowego klucza przeglądarki udostępniającej, losowe identyfikatory połączonych przeglądarek wraz z czasem ich połączenia oraz identyfikatory tymczasowych danych dostępowych do serwera pośredniczącego. Te dane dostępowe wygasają najpóźniej po 2 godzinach. Gdy udostępniający zatrzyma udostępnianie albo gdy jego przeglądarka przez 2 minuty pozostaje nieosiągalna, serwer Administratora kończy sesję: unieważnia dane dostępowe, które jeszcze przechowuje, i usuwa dane sesji z wyjątkiem informacji, że sesja o tym identyfikatorze się zakończyła, i czasu jej zakończenia; te są przechowywane przez 30 dni, aby link nie mógł zostać użyty ponownie. W danych sesji nie są zapisywane adresy IP, hasła, dźwięk, odczyty radia ani polecenia.',
  },
  {
    type: 'ul',
    items: [
      '**Cel:** połączenie przeglądarki użytkownika, który udostępnia radio, z przeglądarkami zaproszonych przez niego osób, na żądanie użytkowników, i zapewnienie, że link działa tylko przez jedną sesję.',
      '**Podstawa:** art. 6 ust. 1 lit. b RODO, czyli wykonanie umowy o świadczenie usługi drogą elektroniczną (udostępniania radia albo słuchania udostępnionego radia), o którą prosi użytkownik.',
      '**Okres:** dane sesji do jej zakończenia; informacja o tym, że sesja o danym identyfikatorze się zakończyła, i czas jej zakończenia przez 30 dni. Usunięte dane sesji mogą jeszcze przez 30 dni pozostawać w automatycznej historii zmian magazynu danych serwera (odtwarzanie do punktu w czasie w Cloudflare Durable Objects), która służy do jego odtwarzania po awarii. Zapisy serwera Administratora (Cloudflare Workers Logs) są przechowywane do 3 dni, ale nie obejmują wywołań, bo ich rejestrowanie jest wyłączone (punkt 3.1). Pozostałe dane techniczne i zdarzenia bezpieczeństwa są przechowywane tak jak w punkcie 3.1. Cloudflare nie podaje stałego okresu przechowywania danych, które przetwarza serwer pośredniczący; zgodnie z [umową powierzenia Cloudflare](https://www.cloudflare.com/cloudflare-customer-dpa/) (załącznik 1) przechowuje je, dopóki ich przetwarzanie jest potrzebne do wykonania umowy między Cloudflare a Administratorem, a najpóźniej do jej wygaśnięcia lub rozwiązania.',
    ],
  },
  {
    type: 'p',
    text: 'Identyfikatory sesji i przeglądarek są losowe i nie są powiązane z kontem, imieniem ani adresem e-mail. Jak wykonać prawa wobec tych danych, opisuje punkt 7.',
  },

  { type: 'h3', text: '3.11. Automatyczne zgłoszenia błędów (za zgodą na analitykę)' },
  {
    type: 'p',
    text: 'Jeśli użytkownik zezwolił na analitykę, aplikacja po błędzie technicznym (np. błędzie w aplikacji albo nieudanym połączeniu z radiem) wysyła na serwer Administratora zgłoszenie. Zawiera ono: rodzaj i krótki kod błędu, komunikat błędu i miejsce w kodzie aplikacji, w którym wystąpił, po usunięciu adresów stron i haseł udostępniania (w trybie RTL-SDR komunikat nie jest wysyłany), adres strony, wersję aplikacji, rodzinę przeglądarki oraz, przy nieudanym połączeniu, rodzaj połączenia, rodzinę odbiornika (ATS Mini albo RTL-SDR), model odbiornika (dla RTL-SDR model tunera i chipu) i kod producenta i produktu USB (VID/PID) wybranego urządzenia. Zgłoszenie nigdy nie zawiera numeru seryjnego odbiornika. Aplikacja wysyła najwyżej 10 zgłoszeń na wizytę. Błędy wywołane przez rozszerzenia przeglądarki albo skrypty innych serwisów nie są wysyłane na serwer. Bez zgody na analitykę nic nie jest wysyłane.',
  },
  {
    type: 'p',
    text: 'Serwer sprawdza zgłoszenie i zapisuje jedną linię w logach aplikacji (Cloudflare Workers Logs). Nie odczytuje przy tym adresu IP ani nagłówka User-Agent, a zgłoszenie nie zawiera identyfikatora użytkownika. Samo żądanie jest obsługiwane jak każde inne (punkt 3.1). Błąd w skrócie trafia też do Google Analytics (punkt 3.2).',
  },
  {
    type: 'ul',
    items: [
      '**Cel:** wykrywanie i naprawianie błędów w aplikacji.',
      '**Podstawa:** zgoda użytkownika na analitykę, art. 6 ust. 1 lit. a RODO.',
      '**Okres:** do 3 dni, zgodnie z zasadami Cloudflare Workers Logs dla planu, z którego korzysta Administrator.',
    ],
  },

  { type: 'h3', text: '3.12. Dziennik zgód' },
  {
    type: 'p',
    text: 'Gdy użytkownik zezwoli na analitykę, zmieni swój wybór albo go cofnie, aplikacja zapisuje to w dzienniku zgód po stronie serwera, w osobnej bazie Cloudflare D1 w jurysdykcji UE. Pierwsze odrzucenie wszystkich kategorii nie jest zapisywane, bo prawo wymaga wykazania zgody, a nie odmowy. Wiersz dziennika zawiera: losowy identyfikator zgody (UUID tworzony w przeglądarce przy pierwszej zgodzie), czas zapisu ustalony przez serwer, wersję informacji o dostawcach, język strony, rodzaj zdarzenia (zgoda, zmiana, cofnięcie, zgoda na nowego dostawcę), miejsce, w którym użytkownik dokonał wyboru (baner, baner aktualizacji, okno ustawień), informację, czy analityka jest włączona, i wersję aplikacji. Dziennik nie zawiera adresu IP, nagłówka User-Agent ani treści informacji, którą widział użytkownik. Żądanie zapisujące wiersz jest obsługiwane jak każde inne (punkt 3.1), więc Cloudflare przetwarza przy nim adres IP, ale aplikacja go nie zapisuje. Identyfikator zgody jest widoczny w ustawieniach cookie. Jeśli zapis się nie powiedzie, zmiana czeka w pamięci lokalnej przeglądarki do następnej wizyty. Wybór użytkownika obowiązuje od razu, niezależnie od dziennika.',
  },
  {
    type: 'ul',
    items: [
      '**Cel:** wykazanie, że użytkownik wyraził zgodę, a także obrona przed roszczeniami.',
      '**Podstawa:** art. 6 ust. 1 lit. c RODO w związku z art. 7 ust. 1 i art. 5 ust. 2 RODO, czyli obowiązek wykazania zgody (w celu wykazania zgody), oraz art. 6 ust. 1 lit. f RODO, czyli prawnie uzasadniony interes Administratora polegający na obronie przed roszczeniami (w celu obrony).',
      '**Okres:** najnowszy wiersz aktualnej zgody jest przechowywany, dopóki zgoda obowiązuje. Wiersze zastąpione późniejszą zmianą są usuwane 3 lata po tej zmianie, a wiersze zgody cofniętej 3 lata po cofnięciu. Usuwanie wykonuje codziennie zadanie cykliczne.',
    ],
  },
  {
    type: 'p',
    text: 'Wiersze dziennika można odnaleźć po identyfikatorze zgody, który użytkownik widzi w ustawieniach cookie. Po jego podaniu Administrator może udostępnić zapisane pod nim wiersze. Dziennik służy wykazaniu zgody, dlatego wiersze nie są usuwane na wniosek przed upływem okresu powyżej (art. 17 ust. 3 lit. e RODO).',
  },

  { type: 'h3', text: '3.13. Raporty o problemach („Wyślij raport”)' },
  {
    type: 'p',
    text: 'Użytkownik może wysłać raport o problemie z ekranu błędu, po nieudanym połączeniu z radiem, odnośnikiem „Zgłoś problem” w stopce albo z menu narzędzi radia. Raport jest wysyłany wyłącznie po kliknięciu „Wyślij raport” i działa tak samo bez zgody na analitykę. Przed wysłaniem aplikacja pokazuje pełną treść raportu, a użytkownik może ją zmienić i odznaczyć dołączenie dziennika połączenia. Raport zawiera: źródło zgłoszenia, wersję aplikacji, język, stronę (bez zapytania i fragmentu), rodzinę i wersję przeglądarki oraz rodzinę systemu operacyjnego (bez pełnego nagłówka User-Agent), rodzaj połączenia z radiem, rodzinę odbiornika (ATS Mini albo RTL-SDR), kod USB VID/PID oraz rodzinę i wersję firmware\'u, dla odbiornika RTL-SDR także model tunera i model chipu, kod błędu i stos wywołań, a także to, co użytkownik sam wpisze w opisie (do 2000 znaków), oraz, jeśli tego nie odznaczy, ostatnie 200 linii dziennika połączenia widoczne w aplikacji, razem z tekstem odbiornika. W trybie RTL-SDR dziennik zawiera tylko krótkie, stałe wpisy: połączono, niepowodzenie z kodem, utrata i odzyskanie strumienia, z modelem tunera i chipu. Z całej treści usuwane są dane dostępowe udostępniania radia (identyfikator pokoju, hasła i klucze). Opis i dziennik mogą zawierać dane, które użytkownik sam w nich zamieści, dlatego aplikacja prosi, by nie wpisywać danych osobowych. Raport nie zawiera adresu e-mail, numeru seryjnego radia, identyfikatora Bluetooth ani identyfikatora użytkownika lub zgody, a serwer nie odczytuje adresu IP ani nagłówka User-Agent.',
  },
  {
    type: 'p',
    text: 'Raporty są zapisywane w osobnej bazie Cloudflare D1 w jurysdykcji UE. Samo żądanie jest obsługiwane jak każde inne (punkt 3.1), a serwer niczego o raporcie nie zapisuje w logach aplikacji.',
  },
  {
    type: 'ul',
    items: [
      '**Cel:** diagnozowanie i naprawianie problemów zgłoszonych przez użytkowników, w szczególności z połączeniem z radiami, których Administrator nie ma.',
      '**Podstawa:** art. 6 ust. 1 lit. f RODO, czyli prawnie uzasadniony interes Administratora polegający na usuwaniu błędów i poprawianiu działania Serwisu.',
      '**Okres:** 12 miesięcy od zapisu. Starsze raporty są usuwane automatycznie przez zadanie cykliczne.',
    ],
  },
  {
    type: 'p',
    text: 'Administrator nie próbuje ustalać, kto wysłał raport, a nic w raporcie nie ma służyć identyfikacji nadawcy: raport nie zawiera identyfikatora użytkownika. Opis i dziennik są dowolnym tekstem, więc mogą zawierać to, co użytkownik w nich zapisał. Ponieważ Administrator nie przechowuje identyfikatora łączącego raport z osobą, stosuje się art. 11 RODO: Administrator nie jest w stanie odnaleźć raportu konkretnej osoby, dopóki wnioskodawca nie poda informacji, które go identyfikują. Jak wykonać prawa wobec takich danych, opisuje punkt 7.',
  },

  { type: 'h3', text: '3.14. Odbierane sygnały radiowe i ich treść' },
  {
    type: 'p',
    text: 'Sygnały radiowe odbierane przez radio lub odbiornik RTL-SDR oraz treść odczytana z nich przez dekodery aplikacji (np. znaki wywoławcze, identyfikatory statków, samolotów i nadajników, pozycje i wiadomości) są odbierane, przetwarzane, nagrywane i eksportowane wyłącznie w przeglądarce i na urządzeniu użytkownika. Nagrania i eksporty dekoderów zapisują się jako pliki na urządzeniu użytkownika; w trybie RTL-SDR nagrania trafiają do folderu wybranego przez użytkownika. Administrator nie otrzymuje tych sygnałów ani ich treści, nie przechowuje ich i nie ma do nich wglądu. Aplikacja nie wysyła treści odczytanej przez dekodery na serwer: wpisy dodane z dekodera do dziennika nasłuchu nie są publikowane w kanale „Ostatnio słyszane” (punkt 3.4). Do innych osób trafia tylko to, co użytkownik sam postanowi udostępnić: dźwięk i odczyty radia, gdy udostępnia radio na zasadach opisanych w punkcie 3.10, oraz pliki, które sam komuś przekaże.',
  },
  {
    type: 'p',
    text: 'Odbierane sygnały i ich treść mogą zawierać dane innych osób, np. identyfikatory lub znaki wywoławcze. Wyłącznie użytkownik decyduje i odpowiada za to, czy odbieranie, nagrywanie, eksportowanie lub udostępnianie danego sygnału lub jego treści jest zgodne z prawem w miejscu, w którym się znajduje. Jeśli użytkownik nagrywa, zapisuje lub udostępnia takie dane, staje się podmiotem odpowiedzialnym za te dane; Administrator nie przetwarza ich w jego imieniu.',
  },

  { type: 'h2', id: 'uslugi-zewnetrzne', text: '4. Usługi innych firm, z którymi łączy się przeglądarka' },
  {
    type: 'p',
    text: 'Niektóre funkcje pobierają dane bezpośrednio od innych firm. Przeglądarka użytkownika łączy się wtedy z ich serwerami, które poznają co najmniej jego adres IP. Te firmy przetwarzają dane na własnych zasadach.',
  },
  {
    type: 'dl',
    items: [
      { term: 'NOAA Space Weather Prediction Center (USA)', desc: 'Adres IP, gdy panel propagacji jest otwarty.' },
      {
        term: 'PSK Reporter',
        desc: 'Adres IP i czteroznakowy lokator, gdy użytkownik wybierze źródło PSK w spotach lub skanerze albo włączy etykiety na skanerze widma przy zapisanej lokalizacji.',
      },
      {
        term: 'AliExpress (serwery zdjęć)',
        desc: 'Adres IP, bez adresu strony, z której użytkownik przychodzi, gdy otwiera stronę produktu w dziale „Akcesoria”.',
      },
      {
        term: 'AliExpress (link partnerski)',
        desc: 'Po kliknięciu linku użytkownik przechodzi do sklepu. AliExpress może zapisać własne pliki cookie, żeby przypisać zakup do programu partnerskiego.',
      },
      { term: 'GitHub', desc: 'Adres IP i standardowe dane przeglądarki, gdy użytkownik kliknie link do pobrania firmware\'u.' },
      {
        term: 'CelesTrak (USA)',
        desc: 'Adres IP, gdy użytkownik w trybie RTL-SDR naciśnie przycisk pobierający elementy orbitalne satelitów. Oprócz adresu IP żądanie zawiera numery katalogowe satelitów i dane techniczne, które wysyła każde żądanie przeglądarki (domenę strony i identyfikator przeglądarki User-Agent); nie zawiera lokatora odbiornika ani adresu strony, z której użytkownik przychodzi.',
      },
    ],
  },
  {
    type: 'p',
    text: 'Rozkład EiBi, dane słoneczne z hamqsl.com, spoty POTA i DX Cluster (HamQTH) oraz listę wydań firmware\'u z GitHuba pobiera serwer Administratora i przekazuje je dalej. Nie wysyła przy tym żadnych informacji o użytkowniku.',
  },
  {
    type: 'p',
    text: 'Pogodę z Norweskiego Instytutu Meteorologicznego (MET Norway) również pobiera serwer Administratora, gdy panel propagacji i pogody jest otwarty, a lokalizacja zapisana (odświeżanie co 30 minut). Przekazuje mu tylko współrzędne zaokrąglone do dwóch miejsc po przecinku (około 1 km), bez adresu IP użytkownika. Odpowiedź jest przechowywana w pamięci podręcznej Cloudflare pod kluczem z tymi współrzędnymi przez najwyżej 6 godzin, a samo żądanie jest obsługiwane jak każde inne (punkt 3.1).',
  },

  { type: 'h2', id: 'odbiorcy', text: '5. Odbiorcy danych' },
  {
    type: 'ul',
    items: [
      '**Cloudflare, Inc. (USA):** hosting, dostarczanie treści, zabezpieczenia, baza danych kanału „Ostatnio słyszane”, licznika wsparcia, dziennika zgód i raportów, serwery łączące przeglądarki podczas udostępniania radia, logi i przekazywanie poczty. Cloudflare przetwarza dane w imieniu Administratora na podstawie umowy powierzenia (Data Processing Addendum).',
      '**Google Ireland Limited (Irlandia), dostawca Google Analytics:** po zgodzie na analitykę otrzymuje dane opisane w punkcie 3.2 i przetwarza je w imieniu Administratora.',
      '**Google Ireland Limited (Irlandia), dostawca usługi Gmail:** prowadzi skrzynkę, do której trafiają wiadomości wysłane na adres kontaktowy. Google przetwarza te dane jako odrębny administrator, na zasadach opisanych w swojej [polityce prywatności](https://policies.google.com/privacy).',
      '**Buy Me a Coffee (Publisherr Inc, USA) i Stripe** (w Europejskim Obszarze Gospodarczym: Stripe Payments Europe, Limited, Irlandia): obsługa wsparcia i płatności w zakresie opisanym w punkcie 3.5.',
      '**Norweski Instytut Meteorologiczny (MET Norway, Norwegia):** zaokrąglone współrzędne potrzebne do pobrania pogody (punkt 4).',
      '**Uczestnicy sesji udostępniania radia:** użytkownik, który udostępnia radio, i każda osoba, która dołącza do jego sesji, otrzymują nawzajem swoje adresy IP, jak przy każdym bezpośrednim połączeniu (punkt 3.10). Osoby dołączające nie otrzymują adresów IP innych osób dołączających.',
      '**Biuro rachunkowe** prowadzące księgowość Administratora: dane o wpłatach potrzebne do rozliczeń.',
      '**Organy publiczne**, np. organy podatkowe, gdy wymagają tego przepisy.',
    ],
  },
  { type: 'p', text: 'Administrator nie sprzedaje danych i nie udostępnia ich w celach marketingowych.' },

  { type: 'h2', id: 'poza-eog', text: '6. Przekazywanie danych poza Europejski Obszar Gospodarczy' },
  {
    type: 'p',
    text: 'Cloudflare, Stripe i Google mogą przetwarzać dane w Stanach Zjednoczonych. Dotyczy to także danych z Google Analytics (punkt 3.2). Według informacji Google (zasady przekazywania danych Google, odnośnik poniżej) Google LLC jest objęty certyfikacją EU-US Data Privacy Framework, a tam, gdzie decyzja o odpowiednim stopniu ochrony nie ma zastosowania, Google stosuje standardowe klauzule umowne. Podstawą przekazania jest decyzja Komisji Europejskiej stwierdzająca odpowiedni stopień ochrony w ramach EU-US Data Privacy Framework, w odniesieniu do firm, które uzyskały certyfikację, albo standardowe klauzule umowne przyjęte przez Komisję Europejską. Buy Me a Coffee przetwarza dane w USA jako odrębny administrator, na zasadach opisanych w swojej polityce prywatności.',
  },
  {
    type: 'p',
    text: 'Te zabezpieczenia są dostępne publicznie: [lista podmiotów certyfikowanych w Data Privacy Framework](https://www.dataprivacyframework.gov/list), [umowa powierzenia Cloudflare](https://www.cloudflare.com/cloudflare-customer-dpa/), [umowa powierzenia Stripe](https://stripe.com/legal/dpa), [zasady przekazywania danych Google](https://policies.google.com/privacy/frameworks) oraz [standardowe klauzule umowne](https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj) przyjęte decyzją wykonawczą Komisji (UE) 2021/914.',
  },

  { type: 'h2', id: 'prawa', text: '7. Prawa użytkownika' },
  { type: 'p', text: 'Każdemu, kogo dane dotyczą, przysługuje prawo:' },
  {
    type: 'ul',
    items: [
      'dostępu do swoich danych i otrzymania ich kopii (art. 15 RODO);',
      'sprostowania danych (art. 16 RODO);',
      'usunięcia danych (art. 17 RODO), z wyjątkiem danych, które Administrator musi przechowywać na podstawie przepisów podatkowych, oraz wierszy dziennika zgód, które służą wykazaniu zgody i obronie przed roszczeniami (punkt 3.12);',
      'ograniczenia przetwarzania (art. 18 RODO);',
      'przenoszenia danych przetwarzanych w celu wykonania umowy (art. 20 RODO), czyli opisanych w punktach 3.4 i 3.5;',
      'sprzeciwu wobec przetwarzania opartego na prawnie uzasadnionym interesie Administratora (art. 21 RODO);',
      'cofnięcia zgody w dowolnym momencie (art. 7 ust. 3 RODO) w ustawieniach cookie, odnośnik „Ustawienia cookie” w stopce Serwisu, bez wpływu na zgodność z prawem przetwarzania dokonanego przed jej cofnięciem;',
      'wniesienia skargi do organu nadzorczego. Organem właściwym dla Administratora jest Prezes Urzędu Ochrony Danych Osobowych (ul. Stanisława Moniuszki 1A, 00-014 Warszawa, [uodo.gov.pl](https://uodo.gov.pl)); skargę można też wnieść do organu nadzorczego w państwie zamieszkania, pracy lub miejsca naruszenia.',
    ],
  },
  {
    type: 'p',
    text: `Wnioski należy kierować na adres ${MAIL}. Administrator odpowiada w ciągu miesiąca. W wyjątkowych przypadkach termin może się wydłużyć o kolejne dwa miesiące, o czym wnioskodawca zostanie poinformowany.`,
  },
  {
    type: 'p',
    text: 'Prawa te dotyczą danych, które Administrator jest w stanie powiązać z konkretną osobą: korespondencji e-mail (wystarczy pisać z tego samego adresu) oraz danych wpłat (należy podać adres e-mail lub imię albo pseudonim użyte przy wpłacie w Buy Me a Coffee). Wpisy kanału „Ostatnio słyszane”, sesje udostępniania radia, dane z Google Analytics, zgłoszenia błędów, raporty o problemach i logi techniczne nie zawierają niczego, co pozwalałoby ustalić, kogo dotyczą, dlatego zgodnie z art. 11 RODO prawa z art. 15–20 RODO można wobec nich wykonać tylko po dostarczeniu informacji pozwalających te dane zidentyfikować, np. czasu i częstotliwości wpisu, który ma zostać usunięty. Wiersze dziennika zgód można odnaleźć po identyfikatorze zgody wyświetlanym w ustawieniach cookie (punkt 3.12).',
  },

  { type: 'h2', id: 'dobrowolnosc', text: '8. Czy podanie danych jest wymagane' },
  {
    type: 'p',
    text: 'Podanie danych jest dobrowolne, a zgoda na analitykę nie jest warunkiem korzystania z Serwisu. Bez adresu IP nie da się technicznie wyświetlić strony. Bez danych wymaganych przez Buy Me a Coffee i Stripe nie można dokonać wpłaty, a bez adresu e-mail nie można otrzymać odpowiedzi na wiadomość.',
  },

  { type: 'h2', id: 'automatyzacja', text: '9. Zautomatyzowane decyzje' },
  {
    type: 'p',
    text: 'Administrator nie podejmuje decyzji opartych wyłącznie na zautomatyzowanym przetwarzaniu, które wywoływałyby skutki prawne lub w podobny sposób istotnie wpływały na użytkownika, i nie tworzy profili reklamowych. Automatycznie działają zabezpieczenia Cloudflare, które mogą zablokować podejrzany ruch, reguła, która na podstawie kraju ustalonego z adresu IP blokuje stronę „Sponsorzy” w niektórych krajach, oraz ocena ryzyka płatności w Stripe, która może odrzucić płatność. Osoba, która uważa, że została zablokowana niesłusznie, może skontaktować się z Administratorem.',
  },

  { type: 'h2', id: 'zmiany', text: '10. Zmiany polityki' },
  {
    type: 'p',
    text: 'Polityka jest aktualizowana, gdy zmieniają się funkcje Serwisu, usługi, z których korzysta Administrator, albo przepisy. Aktualna wersja jest zawsze dostępna na tej stronie, z datą ostatniej zmiany.',
  },
];
