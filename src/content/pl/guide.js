// Content-as-data for the /guides section. Each article is a plain data object
// rendered by the Prose component (src/features/content/Prose). Article bodies
// avoid implementation details (no IndexedDB, HEX/BMP, RGB565, proxy routes,
// etc.) and keep the radio/operating specifics that genuinely help (frequency
// ranges, step tables, BFO/calibration ranges).
//
// Inline markup supported inside block text/items/cells (rendered by Prose):
//   **bold**, `code`, and [label](/internal-link)
//
// Block types: { type: 'p' | 'h2' | 'note', text }
//              { type: 'ul' | 'ol', items: [...] }
//              { type: 'table', columns: [...], rows: [[...], ...] }
//              { type: 'dl', items: [{ term, desc }] }
//
// Optional per-article `gear: [{ gearSlug, productId, blurb }]` powers the
// "Recommended gear" appendix under the article body (src/components/
// RecommendedGear). One entry = one card = one product: `gearSlug` is a
// src/content/gear.js entry slug and `productId` one of that entry's products,
// so the card can deep-link to `/gear/<slug>#product-<productId>` instead of
// dropping the reader at the top of a long page. The card's name is the
// product's own label; `blurb` says why it matters for THIS article. No prices
// and no KV reads, so guide pages stay fully static. List several products when
// several genuinely help; omit the field for guides with no sensible match.
//
// Every article carries `devices: ['ats-mini'] | ['rtl-sdr'] | both` (ids in
// src/content/devices.js): the tags on its card and page, and the hub's device
// filter. The RTL-SDR articles live in ./rtlSdrGuides.js.
//
// An article may also carry an optional `faqs: [{ q, a }]` list. It is rendered
// as an FAQ section after the body AND emitted as FAQPage JSON-LD, so keep the
// answers plain text (no **bold**/[links]) — the visible text and the
// structured data must match exactly.

import { isValidDeviceList } from '../devices.js';
import { GEAR_ITEMS } from './gear.js';
import { RTL_SDR_ARTICLES } from './rtlSdrGuides.js';

// Source badge shown on each article + hub card.
export const SOURCE_LABELS = {
  radio: 'Funkcja radia',
  app: 'Funkcja aplikacji',
  both: 'Radio + aplikacja',
  menu: 'Menu urządzenia',
  reference: 'Informacje',
  buying: 'Poradnik zakupowy',
};

// Ordered sections for the hub. Only sections with at least one published
// article are rendered, so adding more articles later "fills in" the page.
export const GUIDE_SECTIONS = [
  { id: 'connection', title: 'Połączenie i podstawy' },
  { id: 'tuning', title: 'Strojenie' },
  { id: 'signal', title: 'Sygnał i dźwięk' },
  { id: 'finding', title: 'Wyszukiwanie stacji' },
  { id: 'memory', title: 'Pamięć i rozkłady nadawania' },
  { id: 'display', title: 'Wyświetlacz i personalizacja' },
  { id: 'capture', title: 'Zrzuty ekranu i zasilanie' },
  { id: 'advanced', title: 'Funkcje zaawansowane i warunki odbioru' },
  { id: 'sdr-start', title: 'RTL-SDR: pierwsze kroki' },
  { id: 'sdr-use', title: 'RTL-SDR: słuchanie, nagrywanie i dekodowanie' },
  { id: 'buying', title: 'Wybór i zakupy' },
  { id: 'firmware', title: 'Firmware i odzyskiwanie' },
  { id: 'reference', title: 'Informacje' },
];

export const GUIDE_ARTICLES = [
  {
    slug: 'connecting-usb-bluetooth',
    title: 'Podłączanie ATS Mini: USB czy Bluetooth',
    description:
      'Połącz ATS Mini z przeglądarką przez USB lub Bluetooth LE: jednorazowe ustawienie Ad hoc, które przeglądarki działają i jak wybrać między tymi dwoma sposobami.',
    section: 'connection',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'USB lub Bluetooth LE, jednorazowe ustawienie Ad hoc, obsługiwane przeglądarki i które połączenie wybrać.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Web Serial wymaga kabla USB-C z liniami danych — kabel tylko do ładowania zasili radio, ale przeglądarka go nie zobaczy.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'ATS Mini Controller komunikuje się z radiem na dwa sposoby: przez kabel USB (Web Serial) lub bezprzewodowo przez Bluetooth LE (Web Bluetooth). Oba dają ci to samo zdalne sterowanie. Różnią się szybkością i jakością dźwięku. Ten poradnik opisuje jednorazową konfigurację radia, obsługiwane przeglądarki i to, jak wybrać.',
      },
      { type: 'h2', text: 'Zanim się połączysz: włącz Ad hoc w radiu' },
      {
        type: 'p',
        text: 'W radiu otwórz menu ekranowe i przestaw wybrany port w tryb **Ad hoc**: **USB Port → Ad hoc** dla kabla lub **Bluetooth → Ad hoc** dla połączenia bezprzewodowego. Od firmware 2.34 zdalny interfejs USB jest **domyślnie wyłączony**, więc ten krok jest niezbędny. Bez niego radio po prostu ignoruje aplikację. Firmware 2.47 i nowsze mają w tych samych menu także **CAT TS-2000** i **FM-DX**: służą innym programom i w nich radio również ignoruje aplikację.',
      },
      {
        type: 'p',
        text: 'Zostaw prędkość portu szeregowego na domyślnej wartości **115200 baud**. Zła prędkość niczego nie psuje; po prostu zasypuje ekran przypadkowymi znakami. Jeśli więc po połączeniu widzisz bezsensowne znaki, najpierw sprawdź baud rate.',
      },
      { type: 'h2', text: 'Połączenie przez USB' },
      {
        type: 'ol',
        items: [
          'Podłącz radio do komputera kablem USB-C. Musi to być [kabel z liniami danych](/gear/accessories), a nie taki tylko do ładowania — kable wyłącznie ładujące to najczęstszy powód, dla którego radio w ogóle się nie pojawia.',
          'W aplikacji wybierz transport **USB** i kliknij **Connect**.',
          'Wskaż swoje radio w oknie wyboru urządzenia przeglądarki i potwierdź.',
        ],
      },
      {
        type: 'p',
        text: 'Po połączeniu aplikacja odczytuje status radia i masz pełną kontrolę.',
      },
      { type: 'h2', id: 'radio-not-in-the-list', text: 'Jeśli radia nie ma na liście' },
      {
        type: 'ul',
        items: [
          '**Radio jest wyłączone.** Wyłączone radio, także przez **Off Timer**, nie ma portu USB, który przeglądarka mogłaby pokazać. Włącz je i ponownie kliknij **Connect**.',
          '**Kabel nie przesyła danych.** Kabel tylko do ładowania zasila radio, ale lista zostaje pusta. Użyj [kabla z liniami danych](/gear/accessories).',
          '**Szukasz złej nazwy.** Radio rzadko widnieje jako „ATS Mini”. Szukaj pozycji **USB JTAG/serial debug unit** (tak nazywa się port USB układu) albo portu COM w Windowsie, portu **ttyACM** w Linuksie lub **cu.usbmodem** w macOS.',
          '**Przeglądarka nie pokazuje portów szeregowych USB.** Na komputerze użyj Chrome, Edge, Opery albo Firefoxa 151 lub nowszego. Na Androidzie USB wymaga Chrome 148 lub nowszego (zobacz **Obsługiwane przeglądarki** niżej).',
        ],
      },
      {
        type: 'p',
        text: 'Jeśli radio jest na liście, ale aplikacja mówi, że nie udało się otworzyć portu, to inny problem: zobacz następną sekcję.',
      },
      { type: 'h2', id: 'port-will-not-open', text: 'Jeśli port się nie otwiera' },
      {
        type: 'p',
        text: 'Port szeregowy ma naraz jednego użytkownika. Gdy trzyma go coś innego, przeglądarka pokazuje radio na liście, ale nie może go otworzyć. Sprawdź po kolei:',
      },
      {
        type: 'ul',
        items: [
          '**Ta aplikacja w innej karcie lub oknie.** Gdy jest tam połączona z radiem, aplikacja to mówi. Rozłącz się tam albo zamknij tamtą kartę.',
          '**[Instalator firmware](/firmware) w innej karcie.** Trzyma port, dopóki pracuje. Dokończ albo zamknij go tam.',
          '**Ta aplikacja w innej przeglądarce.** Aplikacja nie widzi innych przeglądarek, więc mówi tylko, że port zajmuje inny program. Zamknij kartę w tamtej przeglądarce.',
          '**Inny program:** program CAT, dziennik łączności, program FM-DX, Arduino IDE albo monitor portu szeregowego. Firmware 2.47 i nowsze ma dla takich programów tryby **CAT TS-2000** i **FM-DX**. Zamknij program i spróbuj jeszcze raz.',
          '**W Linuksie brak uprawnień.** Twój użytkownik potrzebuje dostępu do portów szeregowych: dodaj go do grupy **dialout** (**uucp** w Archu), a potem wyloguj się i zaloguj ponownie. Przeglądarka zainstalowana jako Snap lub Flatpak może też potrzebować uprawnienia swojego pakietu do portów szeregowych.',
        ],
      },
      {
        type: 'p',
        text: 'Jeśli nic z tego nie pomaga, odłącz radio i podłącz je ponownie. W Chrome i Edge strona **chrome://device-log** (wpisz ją w pasku adresu) podaje błąd zgłoszony przez system operacyjny.',
      },
      { type: 'h2', text: 'Połączenie przez Bluetooth' },
      {
        type: 'p',
        text: 'Bluetooth LE wymaga **firmware 2.34 lub nowszego**. Ustaw w radiu **Bluetooth → Ad hoc**, wybierz w aplikacji transport **Bluetooth**, kliknij **Connect** i wskaż radio w oknie wyboru. Podobnie jak przy USB wymagane jest fizyczne działanie użytkownika. Jeśli radio ma starsze firmware albo chcesz przejść przez wszystkie kroki, zobacz [Jak włączyć Bluetooth w ATS Mini](/guides/ats-mini-bluetooth-setup).',
      },
      { type: 'h2', text: 'Co wybrać?' },
      {
        type: 'table',
        columns: ['', 'USB', 'Bluetooth LE'],
        rows: [
          ['Zrzuty ekranu', 'Szybko (sekunda lub dwie)', 'Wolno (około 30 sekund)'],
          ['Dźwięk', 'Zasilanie z USB może dodawać szum do wyjścia audio radia', 'Czysty, bo radio pracuje na baterii'],
          ['Najlepsze do', 'Zrzuty ekranu, edycja motywów, praca przy komputerze', 'Czysty dźwięk z wyjścia 3,5 mm, praca bez kabla lub z telefonem'],
          ['Firmware', 'Działa też na starszym firmware', 'Wymaga 2.34+'],
        ],
      },
      {
        type: 'p',
        text: 'Prosta zasada: używaj **USB**, gdy chcesz szybkich zrzutów ekranu lub edytujesz motywy, a **Bluetooth**, gdy chcesz słuchać czystego dźwięku na baterii.',
      },
      { type: 'h2', text: 'Obsługiwane przeglądarki' },
      {
        type: 'p',
        text: 'Aplikacja potrzebuje interfejsów Web Serial lub Web Bluetooth, więc działa w **Chrome, Edge lub Operze** na komputerze (USB i Bluetooth), w **Firefoxie 151** (maj 2026) lub nowszym na komputerze (tylko USB) i w **Chrome na Androidzie**. Za pierwszym razem Firefox prosi o zgodę na używanie portów szeregowych przez stronę. Na Androidzie działa Bluetooth; USB wymaga Chrome 148 lub nowszego i połączenia USB OTG i nie było jeszcze sprawdzone z radiem. Safari nie obsługuje żadnego z tych interfejsów, a gdy twoja przeglądarka nie może się połączyć, aplikacja pokazuje baner z informacją. Potrzebna jest też bezpieczna strona (HTTPS), którą ta witryna już zapewnia.',
      },
      {
        type: 'note',
        text: 'Nie możesz przełączyć transportu w trakcie połączenia. Najpierw się rozłącz, a potem wybierz drugi.',
      },
      { type: 'h2', text: 'Własna strona radia: ats-mini.local' },
      {
        type: 'p',
        text: 'Niezależnie od tej aplikacji oficjalne firmware może udostępniać przez Wi-Fi własny mały interfejs WWW. Ustaw **Settings → Wi-Fi** na tryb punktu dostępu lub połączenia (radio działa tylko w paśmie 2,4 GHz), a potem otwórz **http://ats-mini.local** w przeglądarce w tej samej sieci albo **http://10.1.1.1**, gdy łączysz się z własną siecią radia **ATS-Mini**. Firmware 2.46 i starsze odpowiada zamiast tego pod **http://atsmini.local**. Od 2.47 możesz zmienić nazwę radia w **Config → Connectivity** na tej stronie; nowa nazwa trafia do jego sieci Wi-Fi, do Bluetooth i do adresu (małymi literami, spacje zamieniają się w łączniki). Interfejs WWW istnieje od firmware 2.27 i prowadzi do stron stanu, Memory, Wi-Fi, Config, Patches i Update. W trybach **Off** i **Sync Only** interfejs WWW jest wyłączony.',
      },
      {
        type: 'note',
        text: 'Własna sieć radia **ATS-Mini** nie ma hasła, a jego strona WWW nie wymaga logowania, dopóki go nie ustawisz. Każdy w zasięgu, kto dołączy do tej sieci, i każdy inny, kto ma dostęp do strony, może odczytać zapisane w radiu hasła Wi-Fi, zmienić ustawienia albo podmienić firmware. Ustaw nazwę użytkownika i hasło na stronie **Wi-Fi**, a potem przełącz **Settings → Wi-Fi** na **Connect**, co wyłącza własną sieć radia. Nawet z logowaniem strona działa przez nieszyfrowane HTTP, więc otwieraj ją tylko w zaufanej sieci i nigdy nie udostępniaj jej w internecie.',
      },
      {
        type: 'note',
        text: 'Instrukcja firmware odradza jednoczesne używanie Wi-Fi i Bluetooth, bo radio może działać niestabilnie. Wyłącz Wi-Fi, zanim zaczniesz sterować radiem przez Bluetooth.',
      },
      {
        type: 'p',
        text: 'Pierwszy raz w aplikacji? Zacznij od [O aplikacji i FAQ](/about). Aby zrozumieć, co radio raportuje po połączeniu, zobacz [Odczytywanie panelu statusu](/guides/reading-the-status-panel).',
      },
      {
        type: 'p',
        text: 'Masz zamiast tego odbiornik RTL-SDR? Łączy się przez WebUSB, a nie przez Web Serial ani Bluetooth; zobacz [pierwsze kroki z RTL-SDR](/guides/rtl-sdr-getting-started). Jak przechodzić między tymi dwoma odbiornikami, opisuje [przełączanie między ATS Mini a RTL-SDR](/guides/switching-ats-mini-rtl-sdr).',
      },
    ],
  },

  {
    slug: 'ats-mini-bluetooth-setup',
    title: 'Jak włączyć Bluetooth w ATS Mini',
    description:
      'Sterowanie przez Bluetooth w ATS Mini wymaga firmware 2.34 lub nowszego i jest domyślnie wyłączone. Jak zaktualizować radio, włączyć Ad hoc i się połączyć.',
    section: 'connection',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Dlaczego starsze firmware nie ma sterowania przez Bluetooth, jak zaktualizować radio i które ustawienie je włącza.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Aktualizacja firmware idzie przez USB, więc kabel USB-C do transmisji danych przyda się nawet wtedy, gdy potem chcesz używać Bluetooth.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Nie każde ATS Mini ma sterowanie przez Bluetooth od razu po wyjęciu z pudełka. Pojawiło się ono w **firmware 2.34**, więc radio ze starszym firmware w ogóle go nie ma, a w nowszym pozostaje **wyłączone, dopóki go nie włączysz**. Wystarczą dwa kroki: w razie potrzeby zaktualizuj firmware, a potem ustaw w radiu **Bluetooth** na **Ad hoc**.',
      },
      { type: 'h2', text: 'Krok 1: sprawdź wersję firmware' },
      {
        type: 'p',
        text: 'Najszybciej sprawdzisz to w radiu: otwórz **Settings**. Jeśli jest tam pozycja **Bluetooth**, firmware jest wystarczająco nowe i możesz przejść do kroku 3. Dokładną wersję odczytasz po połączeniu przez USB [kablem USB-C do transmisji danych](/gear/accessories) w [panelu statusu](/guides/reading-the-status-panel). Firmware starsze niż 2.34 odpowiada przez USB bez żadnego ustawienia w radiu, a nowsze wymaga najpierw **USB Port → Ad hoc**.',
      },
      { type: 'h2', text: 'Krok 2: zaktualizuj firmware' },
      {
        type: 'p',
        text: '[Instalator firmware](/firmware) na tej stronie wgrywa wydanie do radia przez USB, wprost z przeglądarki. Odczytuje z układu typ PSRAM, dzięki czemu może dobrać właściwą wersję do twojej płytki, i proponuje wcześniejszą kopię zapasową obecnego obrazu. Cały proces opisuje [Wgrywanie firmware](/guides/installing-firmware). Bluetooth od pierwszej wersji też się poprawił: wydanie 2.43 zwiększyło niezawodność zdalnego sterowania przez Bluetooth, więc wybierz aktualne wydanie, a nie akurat 2.34.',
      },
      { type: 'h2', text: 'Krok 3: włącz tryb Ad hoc' },
      {
        type: 'p',
        text: 'W radiu otwórz menu i przejdź do **Settings → Bluetooth**. Dostępne opcje:',
      },
      {
        type: 'ul',
        items: [
          '**Off** to ustawienie domyślne. Radio nie udostępnia sterowania przez Bluetooth.',
          '**Ad hoc** udostępnia protokół zdalnego sterowania przez Bluetooth LE. **Tego trybu potrzebuje aplikacja.**',
          '**CAT TS-2000** i **FM-DX** (firmware 2.47 i nowsze) to inne protokoły, dla programów sterujących radiem, takich jak flrig i fldigi, oraz dla narzędzi FM-DX. Aplikacja nawiąże połączenie, ale radio nigdy jej nie odpowie.',
          '**HID** służy do pilotów i klawiatur Bluetooth. Radio samo szuka takiego urządzenia, a aplikacja nie połączy się w tym trybie.',
          '**Unpair All** usuwa zapisane parowania Bluetooth i przełącza Bluetooth z powrotem na Off.',
        ],
      },
      { type: 'h2', text: 'Krok 4: połącz się z przeglądarki' },
      {
        type: 'ol',
        items: [
          'Otwórz aplikację w **Chrome, Edge lub Operze** na komputerze albo w **Chrome na Androidzie**. Safari i Firefox nie mają Web Bluetooth.',
          'Wybierz transport **Bluetooth** i kliknij **Connect**.',
          'Wskaż radio w oknie wyboru urządzenia w przeglądarce i potwierdź. Na liście nazywa się **ATS-Mini**, chyba że zmieniono mu nazwę (firmware 2.47 i nowsze, **Config → Connectivity** na stronie WWW radia).',
        ],
      },
      {
        type: 'p',
        text: 'Wszystko działa jak przez USB, z jednym wyjątkiem: zrzut ekranu trwa przez Bluetooth około 30 sekund, a przez kabel sekundę lub dwie. W zamian radio pracuje na baterii, więc szum z USB nie trafia do dźwięku. Szczegóły znajdziesz w [porównaniu USB i Bluetooth](/guides/connecting-usb-bluetooth).',
      },
      { type: 'h2', id: 'if-it-does-not-work', text: 'Jeśli to nie działa' },
      {
        type: 'ul',
        items: [
          '**W menu nie ma pozycji Bluetooth:** firmware jest starsze niż 2.34. Wróć do kroku 2.',
          '**Radia nie ma w oknie wyboru:** sprawdź, czy ustawienie to **Ad hoc**, a nie HID, i czy Bluetooth jest włączony w komputerze lub telefonie.',
          '**Z radiem połączone jest inne urządzenie:** radio przyjmuje naraz jedno połączenie Bluetooth i przestaje się ogłaszać, dopóki jest ono otwarte. Rozłącz inny telefon, komputer, kartę przeglądarki albo aplikację i ponownie kliknij **Connect**.',
          '**Radio jest wyłączone:** wyłączone radio, także przez **Off Timer**, nie pojawia się na liście. Włącz je z Bluetooth ustawionym na Ad hoc.',
          '**Łączenie kończy się po czasie albo przeglądarka mówi, że radio jest poza zasięgiem:** najczęściej wciąż połączone jest inne urządzenie (zobacz wyżej). Jeśli nie, trzymaj radio blisko, wyłącz i włącz w nim Bluetooth (Off, potem Ad hoc) i połącz się ponownie.',
          '**Radio jest w oknie wyboru, ale aplikacja mówi, że nie znaleziono usługi zdalnego sterowania:** system może pamiętać starą listę usług radia. Jeśli radio widnieje w ustawieniach Bluetooth systemu, usuń je tam (zobacz niżej). Wyłącz i włącz radio, a potem połącz się z aplikacji. Aplikacja nie wymaga wcześniejszego sparowania radia w systemie.',
          '**Łączy się, ale aplikacja mówi, że radio nie odpowiada:** ustawienie to najpewniej **CAT TS-2000** albo **FM-DX**. Przełącz je na **Ad hoc** i połącz się ponownie.',
          '**Radio działa niestabilnie:** instrukcja firmware odradza jednoczesne używanie Bluetooth i Wi-Fi. Ustaw **Settings → Wi-Fi** na Off.',
          '**Działało i przestało po Unpair All:** ta opcja wyłącza też Bluetooth, więc wybierz ponownie Ad hoc.',
          '**Masz firmware H. J. Berndta:** zdalne sterowanie przez Bluetooth nie jest w nim potwierdzone (zobacz [Alternatywne firmware](/guides/alternative-firmware)). Połącz się przez USB.',
        ],
      },
      { type: 'h3', id: 'remove-the-radio-from-your-system', text: 'Usuwanie radia z listy Bluetooth systemu' },
      {
        type: 'p',
        text: 'Potrzebne tylko wtedy, gdy radio jest na tej liście. Menu zmieniają się między wersjami systemów; oto obecne ścieżki:',
      },
      {
        type: 'ul',
        items: [
          '**Windows:** Ustawienia → Bluetooth i urządzenia → Urządzenia → radio → Usuń urządzenie.',
          '**macOS:** Ustawienia systemowe → Bluetooth → ⓘ obok radia → Zapomnij to urządzenie.',
          '**Android:** Ustawienia → Połączone urządzenia → radio → Zapomnij, a potem wyłącz i włącz Bluetooth. Nazwy różnią się między producentami telefonów.',
          '**Linux:** `bluetoothctl devices` podaje adres, a `bluetoothctl remove <adres>` usuwa zapamiętaną kopię.',
        ],
      },
      {
        type: 'note',
        text: 'Ten poradnik dotyczy oficjalnego firmware. Jeśli masz inną wersję, zobacz [Alternatywne firmware](/guides/alternative-firmware).',
      },
    ],
    faqs: [
      {
        q: 'Czy ATS Mini obsługuje Bluetooth od razu po zakupie?',
        a: 'Tylko z firmware 2.34 lub nowszym, a nawet wtedy jest on domyślnie wyłączony. Radio ze starszym firmware trzeba najpierw zaktualizować, a potem ustawić Settings → Bluetooth na Ad hoc.',
      },
      {
        q: 'Jakiego trybu Bluetooth potrzebuje ATS Mini Controller?',
        a: 'Ad hoc. Tryb HID służy do pilotów i klawiatur Bluetooth, które sterują radiem bezpośrednio, a aplikacja nie połączy się w tym trybie.',
      },
      {
        q: 'Czy firmware można zaktualizować przez Bluetooth?',
        a: 'Nie w instalatorze na tej stronie, który wgrywa firmware przez USB. Bluetooth służy do zdalnego sterowania, gdy firmware jest już wgrane.',
      },
      {
        q: 'Czy Bluetooth działa na telefonie?',
        a: 'Tak, w Chrome na Androidzie. Przeglądarki na iPhonie nie mają Web Bluetooth, więc aplikacja się tam nie połączy.',
      },
    ],
  },

  {
    slug: 'reading-the-status-panel',
    title: 'Odczytywanie panelu statusu',
    description:
      'Co oznacza każde pole panelu statusu na żywo, od częstotliwości i RSSI po SNR, BFO, kalibrację i baterię, oraz jak włącza się strumień danych.',
    section: 'connection',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Co pokazuje strumień statusu na żywo, pole po polu: RSSI, SNR, BFO, kalibracja, bateria i więcej.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005012017197051',
        blurb:
          'RSSI to przede wszystkim ocena anteny: dłuższy teleskop podnosi ten wskaźnik szybciej niż jakiekolwiek ustawienie.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005012053026120',
        blurb:
          'Przewód masy przypięty do zewnętrznej metalowej części gniazda antenowego kosztuje kilka złotych, a zwykle widać go jako parę dB SNR.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Gdy radio jest połączone, aplikacja pokazuje panel statusu na żywo, który odzwierciedla to, co widać na ekranie samego radia, i aktualizuje się około pięciu razy na sekundę. Ten poradnik wyjaśnia, jak działa ten strumień danych i co oznacza każde pole.',
      },
      { type: 'h2', text: 'Strumień na żywo włącza się sam' },
      {
        type: 'p',
        text: 'Niczego nie musisz włączać. Po połączeniu aplikacja sama uruchamia strumień statusu, więc panel zaczyna się wypełniać w ciągu sekundy lub dwóch. Jedyny element sterujący to polecenie **Toggle Log** (klawisz **T** lub przycisk na ekranie): naciśnij, aby wyciszyć strumień, i naciśnij ponownie, aby go przywrócić.',
      },
      {
        type: 'p',
        text: 'Niemal wszystko, co robi aplikacja (panel statusu, potwierdzanie strojenia, szukanie stacji i skaner widma), opiera się na tym strumieniu. Jeśli więc panel robi się pusty albo operacje zaczynają przekraczać limit czasu, strumień został wyłączony. Naciśnij raz **T**, aby go przywrócić.',
      },
      { type: 'h2', text: 'Pola, jedno po drugim' },
      {
        type: 'dl',
        items: [
          { term: 'Częstotliwość', desc: 'Aktualnie dostrojona częstotliwość, pokazywana tak, jak pokazuje ją radio: MHz dla FM, kHz dla AM i SSB.' },
          { term: 'Pasmo', desc: 'Aktywne pasmo, na przykład VHF, 41M (krótkofalowe pasmo radiofoniczne) lub 40M (pasmo amatorskie).' },
          { term: 'Tryb', desc: 'Tryb demodulacji: FM, AM, LSB lub USB.' },
          { term: 'RSSI', desc: 'Siła odbieranego sygnału w dBµV (0 do 127). Wyższa oznacza mocniejszy sygnał; mała plakietka ocenia go na pierwszy rzut oka.' },
          { term: 'SNR', desc: 'Stosunek sygnału do szumu w dB (0 do 127). Dla zrozumiałego dźwięku liczy się tak samo jak surowa siła. Mocny, ale zaszumiony sygnał bywa gorszy niż słabszy, lecz czystszy.' },
          { term: 'BFO', desc: 'Ma znaczenie tylko w SSB: offset precyzyjnego strojenia (w Hz, do około ±14000), który ustawia cię dokładnie na sygnale jednowstęgowym. Aplikacja ustawia go za ciebie podczas strojenia.' },
          { term: 'Kalibracja', desc: 'Offset kalibracji częstotliwości dla danego pasma (w Hz, do ±2000). Normalnie 0. Zmieniasz go celowo, aby dostroić SSB do zera dudnień.' },
          { term: 'Krok', desc: 'Aktualny krok strojenia: o ile każde kliknięcie enkodera przesuwa częstotliwość.' },
          { term: 'Szerokość pasma', desc: 'Wybrana szerokość filtru odbiornika.' },
          { term: 'AGC', desc: 'Ustawienie automatycznej regulacji wzmocnienia lub tłumienia.' },
          { term: 'Głośność', desc: 'Poziom dźwięku, od 0 (wyciszenie) do 63 (maksimum).' },
          { term: 'Kondensator strojeniowy', desc: 'Wartość diagnostyczna, którą tuner radia raportuje dla bieżącej częstotliwości. Rzadko jej potrzebujesz, ale jest.' },
          { term: 'Bateria', desc: 'Napięcie baterii. Nie jest pokazywane, gdy radio jest w pełni naładowane; ładowanie radio sygnalizuje wtedy sprzętową diodą LED.' },
          { term: 'Wersja firmware', desc: 'Działający firmware. Aplikacja używa tej informacji, aby zdecydować, które funkcje są dostępne. Na przykład szybkie strojenie i Bluetooth wymagają 2.34+.' },
        ],
      },
      {
        type: 'note',
        text: 'RSSI i SNR to dwie najbardziej przydatne liczby podczas polowania na słabe sygnały. Celuj w najlepszy **SNR**, a nie tylko w najwyższe RSSI. Najszybszym sposobem na podniesienie obu jest zwykle [lepsza antena](/gear/antennas).',
      },
      {
        type: 'p',
        text: 'Aby w ogóle mieć jakiś sygnał w panelu, zobacz [Strojenie: kroki, wpisywanie częstotliwości i szybkie strojenie](/guides/tuning-frequency-steps).',
      },
      {
        type: 'p',
        text: 'Używasz odbiornika RTL-SDR? W jego trybie zamiast tego panelu jest pasek stanu; zobacz [pasek stanu RTL-SDR](/guides/rtl-sdr-status-strip).',
      },
    ],
  },

  {
    slug: 'bands-and-band-plan',
    title: 'Pasma i bandplan',
    description:
      'Jak ATS Mini organizuje swój zakres odbioru w nazwane pasma (FM, krótkofalowe pasma radiofoniczne, fale średnie, pasma amatorskie i CB) i jak między nimi przeskakiwać.',
    section: 'tuning',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'FM, krótkofalowe pasma radiofoniczne, fale średnie, pasma amatorskie i CB: jak zorganizowany jest zakres odbioru radia i jak się przełączać.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '32808085878',
        blurb:
          'Zwijany drut wypuszczony przez okno to najtańszy sposób, żeby usłyszeć opisane tu pasma krótkofalowe.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005012017197051',
        blurb:
          'FM i lotnicze VHF działają wprost z teleskopu — jedyne, co im pomaga, to jego długość.',
      },
      {
        gearSlug: 'adapters',
        productId: '1005005250962100',
        blurb:
          'Wszystko większe od teleskopu łączy się z radiem przez gniazdo SMA, więc adapter dobierz przed anteną.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'ATS Mini nie stroi się jak jedna długa skala. Swój zakres odbioru organizuje w nazwane **pasma**, każde z własnym zakresem częstotliwości, domyślnym trybem i pamięcią miejsca, w którym ostatnio byłeś. Ten poradnik wyjaśnia pasma i sposób poruszania się między nimi.',
      },
      { type: 'h2', text: 'Co obejmuje radio' },
      {
        type: 'p',
        text: 'Tak naprawdę dwa światy. Jest radiofonia **VHF FM** od 64 do 108 MHz. I jest wszystko od **150 kHz do 30 MHz**, co obejmuje fale długie, średnie i cały zakres fal krótkich, w AM i emisji jednowstęgowej. Ile z tego naprawdę usłyszysz, zależy głównie od tego, co wkręcisz w gniazdo antenowe; zobacz [poradnik o antenach](/gear/antennas).',
      },
      { type: 'h2', text: 'Nazwane pasma' },
      {
        type: 'ul',
        items: [
          '**VHF.** Radiofoniczne pasmo FM (od 64 do 108 MHz). FM jest dostępne tylko tutaj.',
          '**ALL.** Zakres zbiorczy od 150 do 30000 kHz do swobodnego strojenia po falach długich, średnich i krótkich bez ograniczeń pasm.',
          '**Krótkofalowe pasma radiofoniczne.** Klasyczne "pasma metrowe" (90M, 75M, 60M, 49M, 41M, 31M, 25M, 22M, 19M, 16M, 15M, 13M, 11M), domyślnie w AM, gdzie nadają międzynarodowi nadawcy.',
          '**Fale średnie (MW1, MW2, MW3).** Radiofoniczne pasmo AM i jego obrzeża.',
          '**Pasma amatorskie (krótkofalarskie).** 160M, 80M, 40M i 30M domyślnie w **LSB**; 20M, 17M, 15M, 12M i 10M domyślnie w **USB**.',
          '**CB.** Citizens Band w okolicach 27 MHz, w AM.',
        ],
      },
      {
        type: 'note',
        text: 'Na liście pasm zobaczysz **15M dwa razy**. To nie błąd. Jedno to krótkofalowe pasmo radiofoniczne; drugie to amatorskie pasmo 15 metrów w okolicach 21 MHz. Aplikacja rozróżnia je po częstotliwości, więc wybór właściwego po prostu działa.',
      },
      { type: 'h2', text: 'Przełączanie pasm' },
      {
        type: 'p',
        text: 'Użyj przycisków poprzedniego i następnego pasma albo wybierz pasmo z listy. Aplikacja wybiera najkrótszą drogę po liście pasm, a każde pasmo pamięta częstotliwość i tryb, których ostatnio w nim używałeś. Przeskocz na FM i z powrotem, a wylądujesz dokładnie tam, gdzie skończyłeś.',
      },
      { type: 'h2', text: 'Domyślny tryb to tylko punkt startowy' },
      {
        type: 'p',
        text: 'Każde pasmo otwiera się w sensownym domyślnym trybie: FM na VHF, AM na pasmach radiofonicznych, LSB lub USB na pasmach amatorskich. Potem możesz swobodnie zmieniać tryb, z wyjątkiem VHF, które działa tylko w FM. Zobacz [Tryby odbioru](/guides/reception-modes).',
      },
      {
        type: 'note',
        text: 'Dokładne częstotliwości nadawców i informacje o tym, kto na nich nadaje, znajdziesz we wbudowanej [przeglądarce EiBi](/guides/eibi-schedule-browser) oraz w bandplanach w sekcji [Zasoby](/resources).',
      },
    ],
  },

  {
    slug: 'tuning-frequency-steps',
    title: 'Strojenie: kroki, wpisywanie częstotliwości i szybkie strojenie',
    description:
      'Wpisz częstotliwość, a aplikacja doprowadzi tam radio. Jak działają kroki strojenia w poszczególnych trybach, siatka, do której radio się przyciąga, i szybkie strojenie na firmware 2.34+.',
    section: 'tuning',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Wpisz dowolną częstotliwość, a aplikacja doprowadzi do niej radio, z krokami zależnymi od trybu, przyciąganiem do siatki i szybkim strojeniem na firmware 2.34+.',
    body: [
      {
        type: 'p',
        text: 'Popisowa sztuczka aplikacji to precyzyjne strojenie: wpisujesz częstotliwość, a ona prowadzi tam radio, w razie potrzeby automatycznie przełączając pasmo i tryb. Oto jak działa strojenie i czego się spodziewać.',
      },
      { type: 'h2', text: 'Strojenie krokami' },
      {
        type: 'p',
        text: 'Każde kliknięcie enkodera radia przesuwa częstotliwość o jeden **krok**, a dostępne kroki zależą od trybu. Aplikacja odwzorowuje tabele kroków samego radia:',
      },
      {
        type: 'ul',
        items: [
          '**FM:** 10 kHz, 50 kHz, 100 kHz, 200 kHz, 1 MHz',
          '**AM:** 1 kHz, 5 kHz, 9 kHz, 10 kHz, 50 kHz, 100 kHz, 1 MHz',
          '**SSB (LSB/USB):** 10 Hz, 25 Hz, 50 Hz, 100 Hz, 500 Hz, 1 kHz, 5 kHz, 9 kHz, 10 kHz',
        ],
      },
      {
        type: 'p',
        text: 'Małego kroku używaj do precyzyjnego strojenia, zwłaszcza kroku 10 Hz w SSB do dostrojenia głosu do zera dudnień, a dużego, aby szybko przebiec przez pasmo. Kroki **9 kHz** i **10 kHz** w AM odpowiadają odstępowi kanałów fal średnich stosowanemu w różnych częściach świata: 9 kHz w Europie, Afryce i Azji, 10 kHz w obu Amerykach.',
      },
      { type: 'h2', text: 'Wpisz częstotliwość bezpośrednio' },
      {
        type: 'p',
        text: 'Zamiast klikać krokami, wpisz częstotliwość w panelu strojenia (w kHz lub MHz), a aplikacja zajmie się resztą. Jeśli cel leży w innym paśmie, przełącza pasmo najkrótszą drogą, w razie potrzeby ustawia tryb i ląduje na częstotliwości, pokazując po drodze postęp. Strojenie w trakcie możesz anulować. Jeśli wpiszesz coś poza zakresem radia, aplikacja to odrzuci i pokaże prawidłowy zakres dla bieżącego trybu: **od 64 do 108 MHz** dla FM, **od 150 do 30000 kHz** dla AM i SSB.',
      },
      { type: 'h2', text: 'Siatka strojenia (dlaczego 7038.5 staje się 7039)' },
      {
        type: 'p',
        text: 'Radio może wylądować tylko na określonych częstotliwościach: FM na siatce 10 kHz, AM na siatce 1 kHz, a SSB z dokładnością do 1 Hz (dzięki precyzyjnemu offsetowi BFO). Aplikacja przyciąga twoje żądanie do tej siatki przed wysłaniem, więc wartość wpisana, wysłana i wyświetlona zawsze się zgadzają. Dlatego żądanie 7038.5 kHz w AM stroi do 7039: radio nie ma 7038.5 w AM.',
      },
      { type: 'h2', text: 'Szybkie strojenie na firmware 2.34+' },
      {
        type: 'p',
        text: 'Na firmware **2.34 i nowszym** aplikacja używa bezpośredniego polecenia ustawienia częstotliwości. Jedna instrukcja przenosi radio dokładnie na docelową częstotliwość po ewentualnej zmianie pasma lub trybu, znacznie szybciej i ciszej niż klikanie krokami. Na starszym firmware aplikacja wraca do przechodzenia po skali krok po kroku. Nie musisz nic wybierać; aplikacja wykrywa firmware i wybiera najlepszą ścieżkę.',
      },
      {
        type: 'note',
        text: 'Strojenie opiera się na strumieniu statusu radia. Jeśli strojenie wygląda na zawieszone, strumień najpewniej został wyłączony, więc naciśnij **T**, aby go włączyć z powrotem. Zobacz [Odczytywanie panelu statusu](/guides/reading-the-status-panel).',
      },
    ],
  },

  {
    slug: 'reception-modes',
    title: 'Tryby odbioru: FM, AM, LSB i USB',
    description:
      'Kiedy używać każdego trybu demodulacji w ATS Mini: AM dla radiofonii, emisja jednowstęgowa (LSB/USB) dla krótkofalowców i stacji użytkowych, oraz jak słuchać alfabetu Morse’a.',
    section: 'tuning',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Wybór właściwego trybu: AM dla radiofonii, LSB/USB dla krótkofalowców i stacji użytkowych, oraz jak złapać alfabet Morse’a.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005006546131583',
        blurb:
          'SSB i AM żyją na falach krótkich, gdzie longwire na ununie 9:1 bije fabryczny teleskop na głowę.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005002061156302',
        blurb:
          'Aktywna pętla wyławia słabe nośne AM spod domowych zakłóceń, które w mieszkaniu zagłuszają zwykły drut.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Tryb (czyli "demodulacja") decyduje o tym, jak radio zamienia sygnał w dźwięk. ATS Mini oferuje cztery: **FM, AM, LSB i USB**. Wybór właściwego to różnica między czystą mową a niezrozumiałym gwizdem.',
      },
      { type: 'h2', text: 'Cztery tryby' },
      {
        type: 'dl',
        items: [
          { term: 'FM', desc: 'Szerokopasmowe FM dla radiofonicznego pasma VHF (od 64 do 108 MHz). Dostępne tylko na VHF.' },
          { term: 'AM', desc: 'Tryb nadawców radiofonicznych na falach krótkich i średnich. Jeśli stacja nadaje muzykę i mowę dla szerokiej publiczności, to niemal na pewno AM.' },
          { term: 'LSB / USB', desc: 'Emisja jednowstęgowa (SSB), oszczędny tryb głosowy używany przez radioamatorów i wiele stacji użytkowych. LSB (dolna wstęga) to konwencja poniżej 10 MHz; USB (górna wstęga) powyżej, a na pasmach lotniczych i morskich wszędzie USB.' },
        ],
      },
      { type: 'h2', text: 'Wybór trybu' },
      {
        type: 'ul',
        items: [
          'Stroisz nadawcę radiofonicznego na falach krótkich lub średnich? Użyj **AM**.',
          'Słuchasz krótkofalowców albo łączności użytkowych, jak lotnicze komunikaty pogodowe (VOLMET)? Użyj **SSB**: **USB** dla większości stacji użytkowych i wyższych pasm amatorskich, **LSB** na 40 m i niżej. Jeśli głos brzmi jak postać z kreskówki, jesteś na złej wstędze albo lekko obok częstotliwości.',
          'Chcesz alfabetu Morse’a (CW)? ATS Mini nie ma dedykowanego trybu CW. Słuchaj w **USB lub LSB**, a kropki i kreski staną się słyszalnymi tonami. Dostrój się lekko w bok, aby ustawić wysokość tonu, która ci odpowiada. (Najnowsze [płytki V4](/gear/ats-mini-radio) potrafią też dekodować CW do tekstu na samym radiu.)',
        ],
      },
      { type: 'h2', text: 'Sztuczka: SSB na trudnej stacji AM' },
      {
        type: 'p',
        text: 'Gdy nadawca AM tonie w zakłóceniach albo mocno zanika, przełączenie na SSB i staranne dostrojenie się do jego nośnej (tzw. odbiór ECSS) potrafi wydobyć głos wyraźniej niż AM. Wymaga to pewnej ręki na precyzyjnym [kroku strojenia](/guides/tuning-frequency-steps), ale działa.',
      },
      { type: 'h2', text: 'W aplikacji' },
      {
        type: 'p',
        text: 'Tryb ma przyciski poprzedni/następny oraz listę rozwijaną. VHF jest zablokowane na FM (kontrolki trybu są wyszarzone); pozostałe pasma przełączają się kolejno między LSB, USB i AM. Gdy przywołujesz komórkę pamięci albo stroisz stację z EiBi, aplikacja automatycznie przywraca właściwy tryb.',
      },
      {
        type: 'note',
        text: 'Precyzyjne dostrajanie SSB o maleńkie wartości korzysta w tle z BFO radia, więc zobaczysz, jak wartość **BFO** zmienia się w [panelu statusu](/guides/reading-the-status-panel). Jeśli głosy SSB na jakimś paśmie są stale przesunięte w tonacji, właśnie do tego służy [kalibracja](/guides/calibration-ssb).',
      },
    ],
  },

  {
    slug: 'calibration-ssb',
    title: 'Kalibracja: dostrajanie SSB do zera dudnień',
    description:
      'Dlaczego głosy jednowstęgowe na ATS Mini brzmią czasem za wysoko lub za nisko i jak offset kalibracji dla danego pasma naprawia to względem znanego wzorca.',
    section: 'tuning',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Spraw, aby głosy SSB znów brzmiały naturalnie, dzięki offsetowi kalibracji dla danego pasma, i dowiedz się, jak ustawić go względem wzorca.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005006995780652',
        blurb:
          'Zero-beat robi się ze słuchu — słuchawki dobrze oddające niskie tony ułatwiają śledzenie dudnienia.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Jeśli głosy jednowstęgowe na jakimś paśmie brzmią odrobinę za wysoko lub za nisko, piskliwie albo nienaturalnie głęboko, wzorzec częstotliwości radia jest na tym paśmie lekko przesunięty. Offset **kalibracji** to koryguje.',
      },
      { type: 'h2', text: 'Co robi kalibracja' },
      {
        type: 'p',
        text: 'To niewielka korekta częstotliwości dla danego pasma (do około ±2000 Hz), która dostraja radio tak, aby pokazywana częstotliwość zgadzała się z rzeczywistością. Ponieważ jest zapisywana osobno dla każdego pasma, możesz poprawić jedno pasmo bez ruszania innych, a na nowszym firmware LSB i USB mają oddzielne wartości.',
      },
      { type: 'h2', text: 'Jak ją ustawić' },
      {
        type: 'ol',
        items: [
          'Dostrój się w SSB do sygnału, którego częstotliwość znasz dokładnie. Idealna jest stacja czasu, jak WWV lub CHU, albo dowolna nośna na znanej częstotliwości.',
          'Posłuchaj wysokości tonu. Poprawnie skalibrowany sygnał SSB brzmi naturalnie; stała nośna przy zerze dudnień schodzi do niskiego pomruku, który zanika ku ciszy.',
          'Przesuwaj kalibrację w górę lub w dół, aż ton zabrzmi właściwie (albo nośna dojdzie do zera dudnień). Bieżąca wartość jest widoczna w panelu statusu.',
        ],
      },
      {
        type: 'p',
        text: 'To wszystko. Pasmo jest teraz dokładne. Zwykle robisz to tylko raz na pasmo i tylko jeśli używasz SSB.',
      },
      { type: 'h2', text: 'W aplikacji' },
      {
        type: 'p',
        text: 'Kalibracja ma przyciski w górę i w dół, a wartość (opisana jako kalibracja w [panelu statusu](/guides/reading-the-status-panel)) zmienia się podczas regulacji.',
      },
      {
        type: 'note',
        text: 'Kalibracja ma znaczenie tylko dla precyzji SSB. Jeśli słuchasz wyłącznie nadawców AM i FM, zostaw ją na 0. A jeśli SSB gdzie indziej brzmi dobrze, nie "naprawiaj" pasma, które nie jest zepsute. Najlepszymi wzorcami są stacje czasu; znajdziesz je w sekcji [Zasoby](/resources).',
      },
    ],
  },

  {
    slug: 'bandwidth-selectivity',
    title: 'Szerokość pasma i selektywność',
    description:
      'Jak szerokość filtru ATS Mini wyważa jakość dźwięku i odporność na zakłócenia, dostępne szerokości w poszczególnych trybach i kiedy warto zawęzić.',
    section: 'signal',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Wyważ jakość dźwięku i odporność na zakłócenia: szerokości filtru w poszczególnych trybach i kiedy zawęzić na zatłoczonym paśmie.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005006995780652',
        blurb:
          'Wąskie filtry ocenia się uchem; przyzwoite słuchawki pozwalają usłyszeć różnicę między szerokościami.',
      },
    ],
    body: [
      {
        type: 'p',
        text: '**Szerokość pasma** określa, jak szeroki wycinek widma radio odbiera. Szerszy przepuszcza więcej dźwięku (i więcej sąsiadów); węższy odrzuca zakłócenia kosztem przytłumionego brzmienia. Na zatłoczonym paśmie krótkofalowym to jedna z najbardziej przydatnych kontrolek.',
      },
      { type: 'h2', text: 'Dostępne szerokości' },
      { type: 'p', text: 'Wybór zależy od trybu:' },
      {
        type: 'ul',
        items: [
          '**AM:** 1.0, 1.8, 2.0, 2.5, 3.0, 4.0 i 6.0 kHz',
          '**SSB:** 0.5, 1.0, 1.2, 2.2, 3.0 i 4.0 kHz',
          '**FM:** automatycznie',
        ],
      },
      { type: 'h2', text: 'Jak wybrać' },
      {
        type: 'p',
        text: 'Zacznij szeroko, dla najlepszej wierności dźwięku. Jeśli stacja z sąsiedniego kanału zachodzi na twoją, zmniejszaj szerokość pasma, aż zakłócenie zniknie. Dźwięk robi się bardziej matowy, ale łatwiej go zrozumieć. Dla głosu SSB dobrym punktem wyjścia jest około 2.2–3.0 kHz; zawęź do 1.0–1.2 kHz, aby wygrzebać słaby sygnał z pile-upu. Dla nadawcy AM bez zakłóceń najlepiej brzmi od 4 do 6 kHz; zejdź do 2–3 kHz, gdy pasmo jest zatłoczone.',
      },
      { type: 'h2', text: 'W aplikacji' },
      {
        type: 'p',
        text: 'Szerokość pasma ma przyciski poprzedni/następny, a bieżąca szerokość jest widoczna w panelu statusu. W FM nie ma nic do ustawiania; radio robi to samodzielnie.',
      },
      {
        type: 'note',
        text: 'Szerokość pasma i [krok strojenia](/guides/tuning-frequency-steps) współpracują ze sobą: wąski filtr pomaga tylko wtedy, gdy jesteś dokładnie dostrojony do sygnału.',
      },
    ],
  },

  {
    slug: 'gain-agc-attenuator',
    title: 'Wzmocnienie: AGC, tłumik, AVC i soft mute',
    description:
      'Zarządzaj wzmocnieniem ATS Mini, aby okiełznać silne sygnały i podbić słabe: AGC i tłumik RF oraz ustawienia AVC i soft mute w menu.',
    section: 'signal',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Okiełznaj silne sygnały i podbij słabe dzięki AGC, tłumikowi RF oraz ustawieniom AVC i soft mute w menu.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005008634150165',
        blurb:
          'Aktywny whip to dokładnie ta antena, która przesterowuje wejście odbiornika — po to jest tłumik.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005002061156302',
        blurb:
          'Własne wzmocnienie pętli potrafi wepchnąć silną lokalną stację w zniekształcenia, więc licz się z tłumieniem, nie z AGC.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Kontrolki wzmocnienia decydują, jak mocno odbiornik pracuje nad sygnałem. Przez większość czasu automatyka robi to dobrze. Gdy sobie nie radzi, przy huczącym lokalnym nadajniku albo szepcie na granicy szumu, pomagają właśnie te kontrolki.',
      },
      { type: 'h2', text: 'AGC i tłumik' },
      {
        type: 'p',
        text: '**AGC** (automatyczna regulacja wzmocnienia) stale dostosowuje wzmocnienie, aby głośne i ciche stacje wychodziły na podobnym poziomie. Do normalnego słuchania zostaw je włączone. Wyłącz je, a zamiast tego możesz ustawić ręczne **tłumienie**, celowo zmniejszając wzmocnienie stopnia wejściowego. To lekarstwo na bardzo silny lokalny sygnał, który przesterowuje odbiornik i rozrzuca po paśmie zniekształcenia albo "duchy". (Tłumienie dotyczy AM i FM; w SSB nie jest używane.)',
      },
      { type: 'h2', text: 'Kiedy sięgnąć po tłumienie' },
      {
        type: 'ul',
        items: [
          'Sygnał silnej stacji jest zniekształcony albo ta sama stacja pojawia się w kilku miejscach? Dodaj tłumienie. To częsty przypadek przy [antenach aktywnych i długich drutach](/gear/antennas), które podają do radia znacznie więcej sygnału niż fabryczny teleskop.',
          'Ścigasz coś słabego na cichym paśmie? Zostaw AGC włączone i wzmocnienie wysoko.',
        ],
      },
      { type: 'h2', text: 'AVC i soft mute (z menu urządzenia)' },
      {
        type: 'p',
        text: 'Trzy kolejne ustawienia znajdują się w menu ekranowym samego radia, a nie jako osobne przyciski aplikacji:',
      },
      {
        type: 'ul',
        items: [
          '**AVC** (automatyczna regulacja głośności) ustawia górny pułap wzmocnienia AM/SSB, przydatny, gdy AGC za mocno podbija szum między słowami.',
          '**Soft mute** przycisza dźwięk na bardzo słabych sygnałach AM/SSB, aby złagodzić szum tła.',
          '**Squelch**, na nowszym firmware, potrafi całkiem wyciszyć dźwięk, dopóki sygnał nie przekroczy progu siły.',
        ],
      },
      {
        type: 'p',
        text: 'Do wszystkich tych ustawień dotrzesz z przeglądarki, sterując menu radia przyciskami nawigacyjnymi **Left / OK / Right**, dokładnie tak, jak robiłbyś to enkoderem na radiu.',
      },
      {
        type: 'note',
        text: 'Jeśli pasmo brzmi ostro i szumi między stacjami, spróbuj obniżyć AVC albo włączyć soft mute, zanim sięgniesz po głośność.',
      },
    ],
  },

  {
    slug: 'audio-streaming',
    title: 'Przesyłanie dźwięku z radia do przeglądarki',
    description:
      'Słuchaj ATS Mini przez komputer lub telefon, kierując jego wyjście audio do przeglądarki. Jaki kabel jest potrzebny, jakie uprawnienie i kiedy to się opłaca.',
    section: 'signal',
    devices: ['ats-mini'],
    source: 'app',
    summary:
      'Usłysz radio przez komputer lub telefon: kabel, uprawnienie przeglądarki i kiedy warto to zrobić.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005006519284690',
        blurb:
          'Tania droga do osobnego wejścia w laptopie z jednym combo jackiem — trzymaj radio cicho, to wejście jest mikrofonowe.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005008878873162',
        blurb:
          'Obsługuje mikrofon słuchawkowy, więc z adapterem TRS→TRRS daje laptopowi wejście USB dla radia. Na tym zestawie testowano udostępnianie radia.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005006995780652',
        blurb:
          'Odsłuch na przyzwoitych słuchawkach mówi, czy strumieniujesz sygnał, czy szum wokół niego.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Aplikacja steruje radiem i pokazuje jego ekran, ale **dźwięk** nadal wychodzi z głośnika radia. Jeśli wolisz słyszeć go przez komputer lub telefon, aby słuchać na słuchawkach i jednocześnie sterować wszystkim na ekranie, możesz skierować dźwięk radia do przeglądarki.',
      },
      { type: 'h2', text: 'Czego potrzebujesz' },
      {
        type: 'ul',
        items: [
          'Kabla z **wyjścia słuchawkowego 3.5 mm** radia do **wejścia** audio komputera (line-in albo tania karta dźwiękowa USB, jeśli komputer ma tylko gniazdo mikrofonowe).',
          'Jednej z tych samych przeglądarek, których aplikacja i tak wymaga.',
        ],
      },
      { type: 'h2', text: 'Konfiguracja' },
      {
        type: 'ol',
        items: [
          'Podłącz kabel audio z gniazda słuchawkowego radia do wejścia komputera.',
          'W aplikacji otwórz **Connect Sound** i pozwól przeglądarce użyć wejścia audio, gdy o to poprosi.',
          'Dźwięk na żywo odtwarza się na stronie; poziom ustawiasz głośnością samego radia.',
        ],
      },
      {
        type: 'p',
        text: 'Ta ścieżka audio jest niezależna od połączenia sterującego USB lub Bluetooth. To po prostu analogowy dźwięk przenoszony kablem do komputera.',
      },
      { type: 'h2', text: 'Kiedy warto' },
      {
        type: 'p',
        text: 'Najlepiej sprawdza się z połączeniem **Bluetooth**. Radio pracuje na baterii, więc w dźwięku nie ma szumu z zasilania USB, a ty dostajesz czysty dźwięk na komputerze, sterując radiem bezprzewodowo. Przez USB też działa, ale zasilanie z USB może dodać do wyjścia radia lekki przydźwięk. Zobacz [Podłączanie ATS Mini](/guides/connecting-usb-bluetooth), aby poznać ten kompromis. A niezależnie od tego, czy słuchasz przez komputer, czy prosto z gniazda 3.5 mm radia, [porządne słuchawki przewodowe](/gear/accessories) wyraźnie ułatwiają słuchanie słabych sygnałów.',
      },
      {
        type: 'note',
        text: 'Potrzebujesz **wejścia** audio w komputerze. Laptopy często mają tylko wspólne gniazdo słuchawkowo-mikrofonowe, więc najprostszym rozwiązaniem jest karta dźwiękowa USB z wejściem liniowym lub mikrofonowym.',
      },
    ],
  },

  {
    slug: 'seek-stations',
    title: 'Szukanie stacji: automatyczne przeszukiwanie pasma',
    description:
      'Pozwól ATS Mini przeskanować pasmo i zatrzymać się na następnej słuchalnej stacji. Jak działa szukanie stacji w aplikacji, progi czułości i ograniczenie SSB.',
    section: 'finding',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Przeszukuj pasmo bez kręcenia gałką i zatrzymuj się na następnej słuchalnej stacji, z regulowaną czułością.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005012017197051',
        blurb:
          'Seek zatrzyma się tylko na stacjach, które dostarczy antena — dłuższy teleskop daje mu więcej do znalezienia.',
      },
      {
        gearSlug: 'antennas',
        productId: '32808085878',
        blurb:
          'Na falach krótkich kilka metrów drutu zmienia pusty przemiat w listę trafień.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Zamiast stroić klik po kliku, **szukanie stacji** skanuje pasmo za ciebie i zatrzymuje się, gdy znajdzie stację wartą posłuchania. To najszybszy sposób, aby przejrzeć, co jest teraz aktywne.',
      },
      { type: 'h2', text: 'Jak to działa' },
      {
        type: 'p',
        text: 'Otwórz panel szukania, wybierz kierunek, a aplikacja będzie przechodzić przez bieżące pasmo, obserwując sygnał. Zatrzymuje się, gdy zarówno siła (RSSI), jak i jakość (SNR) przekroczą próg, więc pomija martwą ciszę i słaby szum, a ląduje na czymś, co naprawdę da się usłyszeć. Jeśli obejdzie całe pasmo bez trafienia, zatrzymuje się sama. W każdej chwili możesz anulować, a w trakcie widzisz na żywo częstotliwość, RSSI i SNR.',
      },
      { type: 'h2', text: 'Regulacja czułości' },
      {
        type: 'p',
        text: 'Progi można dostrajać. Wartości domyślne są celowo wypośrodkowane (na AM nieco surowsze niż na FM); obniż je, aby zatrzymywać się na słabszych stacjach, podnieś, aby pomijać wszystko poza mocnymi. Jeśli szukanie obiega całe pasmo i niczego nie znajduje, twoje progi mogą być za wysokie na obecne warunki.',
      },
      { type: 'h2', text: 'SSB to wyjątek' },
      {
        type: 'p',
        text: 'Szukanie stacji działa w FM i AM. Nie jest dostępne w SSB, gdzie przeskakiwanie do "następnej stacji" nie ma sensu. Te pasma strój ręcznie precyzyjnym [krokiem](/guides/tuning-frequency-steps).',
      },
      {
        type: 'note',
        text: 'Szukanie stacji opiera się na strumieniu statusu radia. Jeśli nic się nie dzieje, strumień najpewniej został wyłączony, więc naciśnij **T**, aby go włączyć z powrotem. Aby przed szukaniem zobaczyć obraz aktywności na paśmie, wypróbuj [Skaner widma](/guides/spectrum-scanner).',
      },
    ],
  },

  {
    slug: 'spectrum-scanner',
    title: 'Skaner widma',
    description:
      'Przemiataj zakres częstotliwości i wykreślaj siłę sygnału, aby zobaczyć, gdzie jest aktywność, w widoku w stylu panadaptera, którego sam ATS Mini nie ma, a potem dostrój się do piku.',
    section: 'finding',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Przemieć zakres i wykreśl siłę sygnału, aby jednym spojrzeniem wypatrzyć aktywność, a potem dostroić się do piku.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005009820373409',
        blurb:
          'Przemiat jest tak szeroki jak antena: ta obejmuje 100 kHz – 30 MHz, czyli cały zakres, który rysuje skaner.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005006546131583',
        blurb:
          'Longwire na ununie 9:1 daje skanowi realne sygnały do narysowania zamiast płaskiego szumu.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Skaner widma przemiata zakres częstotliwości i rysuje siłę sygnału jako wykres, więc jednym spojrzeniem widzisz, gdzie jest aktywność. To widok w stylu panadaptera, którego samo radio nie ma.',
      },
      {
        type: 'image',
        src: '/images/app/scanner-pl.webp',
        alt: 'Skaner przechodzący pasmo 31 m: na górze ustawienia zakresu, wykres siły sygnału z nazwami stacji i postęp przebiegu.',
        caption: 'Przebieg pasma 31 m z nazwami stacji z listy EiBi.',
        width: 1200,
        height: 1053,
      },
      { type: 'h2', text: 'Uruchamianie skanu' },
      {
        type: 'p',
        text: 'Otwórz skaner i wybierz, co przemiatać: pasmo lub własny zakres częstotliwości, krok między punktami oraz tryb i szerokość pasma, w których nasłuchiwać. Uruchom go, a aplikacja przejdzie przez cały zakres, nanosząc siłę (i SNR) w każdym punkcie i powtarzając przebieg w sposób ciągły, aby obraz pozostawał aktualny.',
      },
      { type: 'h2', text: 'Odczytywanie wykresu' },
      {
        type: 'p',
        text: 'Ślad jest kolorowany według sygnału, od czerwieni dla słabych sygnałów, przez żółć, po zieleń dla mocnych, więc piki rzucają się w oczy, a znacznik pokazuje, gdzie aktualnie jest przebieg. Wysoki zielony pik to aktywna częstotliwość warta posłuchania.',
      },
      { type: 'h2', text: 'Od piku do słuchania' },
      {
        type: 'p',
        text: 'Kliknij pik, a aplikacja dostroi radio prosto do niego. Dzięki temu skaner to szybki sposób na znalezienie ruchliwych miejsc na paśmie i wskoczenie na nie, zamiast polowania klik po kliku.',
      },
      { type: 'h2', text: 'Dobór zakresu i kroku' },
      {
        type: 'p',
        text: 'Szeroki zakres z grubym krokiem daje szybki przegląd całego pasma; wąski zakres z drobnym krokiem przybliża kilka kanałów w szczegółach. Dopasuj tryb i szerokość pasma do tego, czego się spodziewasz, na przykład AM z kilkoma kHz szerokości pasma na paśmie radiofonicznym.',
      },
      {
        type: 'note',
        text: 'Tak jak szukanie stacji i strojenie, skaner potrzebuje strumienia statusu radia. Jeśli wykres pozostaje płaski, strumień najpewniej został wyłączony, więc naciśnij **T**, aby go włączyć z powrotem. Przebieg to więcej pracy niż pojedyncze strojenie, więc trwa chwilę, zwłaszcza przez Bluetooth.',
      },
    ],
  },

  {
    slug: 'memory-channels',
    title: 'Komórki pamięci: tworzenie, edycja, wgrywanie i kopie zapasowe',
    description:
      'Odczytuj, edytuj i porządkuj 99 komórek pamięci ATS Mini z przeglądarki, wgrywaj je z powrotem z weryfikacją każdej komórki oraz twórz kopie zapasowe i udostępniaj je jako plik.',
    section: 'memory',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Porządkuj 99 komórek pamięci radia w przeglądarce, wgrywaj z weryfikacją każdej komórki oraz twórz kopie zapasowe i udostępniaj je jako plik.',
    body: [
      {
        type: 'p',
        text: 'ATS Mini przechowuje do **99 ulubionych stacji**, a każda z nich pamięta częstotliwość, pasmo i tryb. Panel boczny pamięci w aplikacji pozwala je odczytać, edytować z walidacją, której nie oferuje menu samego radia, bezpiecznie zapisać z powrotem i trzymać kopię zapasową w pliku.',
      },
      {
        type: 'image',
        src: '/images/app/memory-pl.webp',
        alt: 'Lista Pamięć: siedem nazwanych komórek z częstotliwością, emisją i pasmem, przy każdej strojenie i edycja, niżej puste komórki.',
        caption: 'Lista pamięci z nazwami komórek z firmware 2.42+.',
        width: 800,
        height: 1428,
      },
      { type: 'h2', text: 'Odczyt zawartości radia' },
      {
        type: 'p',
        text: 'Otwórz kartę **Memory**, a aplikacja poprosi radio o wszystkie 99 komórek i je wyświetli. Puste komórki pojawiają się jako wolne pozycje, które możesz wypełnić.',
      },
      { type: 'h2', text: 'Edycja, dodawanie i usuwanie' },
      {
        type: 'p',
        text: 'Edytuj komórkę, a aplikacja wstępnie wypełni ją bieżącą częstotliwością, pasmem i trybem radia (klasyczne "zapisz to, czego właśnie słucham") albo dotychczasowymi wartościami komórki. Zanim przyjmie zmianę, sprawdza, czy częstotliwość mieści się w paśmie i czy tryb jest prawidłowy, więc nie da się przygotować niemożliwego wpisu. Możesz dodać stację do dowolnej pustej komórki albo wyczyścić tę, której już nie chcesz. Zmiany są odkładane ze znacznikiem "zmodyfikowano" i licznikiem niezapisanych edycji, więc nic nie trafia do radia, dopóki nie zdecydujesz się wgrać.',
      },
      { type: 'h2', text: 'Nazwy komórek (firmware 2.42 i nowszy)' },
      {
        type: 'p',
        text: 'Od oficjalnego firmware 2.42 każda komórka może mieć też **nazwę** do 9 znaków, którą radio pokazuje w menu pamięci i pod pasującą częstotliwością. Aplikacja wyświetla komórki pod tą nazwą, pozwala ją nadać lub zmienić przy edycji, a stacji zapisanej z przeglądarki EiBi nadaje jej nazwę nadawcy, skróconą tak, żeby się zmieściła. Nazwy mogą zawierać litery bez polskich znaków, cyfry, spacje i podstawowe znaki interpunkcyjne, bo tylko takie radio potrafi wyświetlić. Na starszym firmware pola nazwy nie ma i nic związanego z nazwami nie trafia do radia.',
      },
      { type: 'h2', text: 'Wgrywanie z weryfikacją' },
      {
        type: 'p',
        text: '**Upload** zapisuje przygotowane komórki z powrotem do radia, a następnie odczytuje je ponownie i porównuje każdą z nich (częstotliwość, pasmo i tryb, a na firmware 2.42+ także nazwę), raportując, ile przeszło weryfikację, i oznaczając te, które się nie zgadzały. Ta kontrola przez odczyt zwrotny to różnica między nadzieją, że zapis się udał, a pewnością, że tak było.',
      },
      { type: 'h2', text: 'Przywoływanie: skok do zapisanej stacji' },
      {
        type: 'p',
        text: 'Naciśnij przycisk odtwarzania przy dowolnej zapisanej komórce, a aplikacja w jednym kroku dostroi radio do tej częstotliwości i przywróci zapisany tryb. Pamięć zapisana w USB wraca w USB, a nie w trybie, w którym akurat jesteś.',
      },
      { type: 'h2', text: 'Kopia zapasowa, przywracanie i udostępnianie' },
      {
        type: 'p',
        text: '**Save** eksportuje wszystkie 99 komórek do małego pliku na komputerze; **Load** wczytuje go z powrotem. To twoja kopia zapasowa przed eksperymentami, przywracanie po resecie firmware i łatwy sposób na podzielenie się dopracowaną listą stacji z innym posiadaczem ATS Mini.',
      },
      {
        type: 'note',
        text: 'Komórki są śledzone po numerze komórki, a nie po pozycji na liście, więc zapisywanie z przeglądarki EiBi ani dodanie nowego wpisu nigdy po cichu nie nadpisze niewłaściwego kanału.',
      },
      {
        type: 'p',
        text: 'Szukasz stacji do zapisania? [Przeglądarka rozkładu nadawania EiBi](/guides/eibi-schedule-browser) potrafi wysłać dowolną audycję prosto do komórki pamięci.',
      },
    ],
  },

  {
    slug: 'eibi-schedule-browser',
    title: 'Przeglądarka rozkładu nadawania EiBi',
    description:
      'Sprawdź, co właśnie nadaje na falach krótkich: przeglądaj wbudowany rozkład EiBi, filtruj po czasie nadawania, odległości i języku, a potem jednym kliknięciem dostrój ATS Mini albo odbiornik RTL-SDR.',
    section: 'memory',
    devices: ['ats-mini', 'rtl-sdr'],
    source: 'both',
    summary:
      'Znajdź, co jest teraz na antenie, dzięki wbudowanemu rozkładowi EiBi, filtrowanemu po czasie nadawania, odległości i języku. Dostrój lub zapisz jednym kliknięciem.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '32808085878',
        blurb:
          'EiBi mówi, co jest na antenie; drut za oknem decyduje, ile z tego naprawdę usłyszysz.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005002061156302',
        blurb:
          'Stacje nadające z małą mocą wymagają cichszego odbioru, jaki w zaszumionym mieszkaniu daje aktywna pętla.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Fale krótkie są pełne stacji, ale wiedzieć, czego słuchasz, albo czego mógłbyś posłuchać właśnie teraz, to połowa tego hobby. Aplikacja ma wbudowany rozkład EiBi, darmową listę audycji krótkofalowych, więc możesz go przeglądać bez opuszczania strony.',
      },
      {
        type: 'image',
        src: '/images/app/stations-pl.webp',
        alt: 'Lista Stacje, „Teraz na antenie”: wyszukiwarka, filtry i audycje z częstotliwością, językiem, obszarem i godziną zakończenia.',
        caption: 'Stacje nadające w chwili robienia zrzutu.',
        width: 800,
        height: 1204,
      },
      { type: 'h2', text: 'Jest wbudowany i działa offline' },
      {
        type: 'p',
        text: 'Otwórz kartę **EiBi**, a rozkład załaduje się do aplikacji. Dane są zapisywane lokalnie w przeglądarce, więc po pierwszym pobraniu są dostępne offline i otwierają się natychmiast. Przycisk **Refresh** aktualizuje je, gdy ukaże się nowy sezon. (Rozkłady EiBi zmieniają się kilka razy w roku.)',
      },
      { type: 'h2', text: 'Co jest teraz na antenie' },
      {
        type: 'p',
        text: 'Domyślnie lista jest przefiltrowana do **Currently on-air**, czyli tylko stacji nadających w tej chwili, na podstawie czasów transmisji każdego wpisu (w UTC) i dni, w których nadaje. Lista sama aktualizuje się z upływem czasu, więc zawsze odzwierciedla to, do czego naprawdę możesz się dostroić. Wyłącz filtr, aby zobaczyć pełny rozkład, łącznie ze stacjami, które teraz milczą.',
      },
      { type: 'h2', text: 'Sortowanie po odległości' },
      {
        type: 'p',
        text: 'Posortuj według lokalizacji, aby uszeregować stacje po tym, jak daleko od ciebie jest nadajnik. Najbliższe są często najmocniejsze. Wybranie tej opcji sprawia, że przeglądarka pyta o twoją lokalizację (możesz odmówić). Sortowanie używa jej wyłącznie do obliczania odległości w przeglądarce. Z tej samej zapisanej lokalizacji korzystają też widżet pogody, spoty PSK Reporter i udostępnianie wpisów z dziennika, co opisuje [polityka prywatności](/privacy-policy).',
      },
      { type: 'h2', text: 'Wyszukiwanie i grupowanie' },
      {
        type: 'p',
        text: 'Szukaj po nazwie stacji, języku, obszarze docelowym lub kraju. **Group duplicates** zwija wiele wpisów na jednej częstotliwości w jedną kartę pokazującą wszystkich, którzy dzielą ten kanał, co przydaje się do ustalenia, którą z kilku stacji właściwie słyszysz.',
      },
      { type: 'h2', text: 'Od listy do słuchania' },
      {
        type: 'p',
        text: 'Każdy wpis ma dwie akcje. **Tune** prowadzi radio prosto do tej stacji, we właściwym trybie. **Save** wrzuca ją do pierwszej wolnej komórki pamięci. Stamtąd możesz ją wgrać do radia; zobacz [Komórki pamięci](/guides/memory-channels).',
      },
      { type: 'h2', text: 'EiBi z odbiornikiem RTL-SDR' },
      {
        type: 'p',
        text: 'W trybie RTL-SDR rozkład jest w panelu bocznym, w **Stacje → EiBi**. Tam nigdy nie pobiera się sam: raz naciśnij **Pobierz rozkład** (około 1 MB), a kopia będzie wspólna z trybem ATS Mini w tej przeglądarce. **Pokaż** zawęża listę do stacji **W widoku** na widmie, na **Tym paśmie** albo **Wszystkie**, a naciśnięcie wiersza stroi aktywne VFO. Zapis do komórki pamięci, ulubione i sortowanie po odległości należą do ATS Mini i tam ich nie ma. Fale krótkie na odbiorniku USB wymagają drogi na KF; zobacz [fale krótkie na RTL-SDR](/guides/rtl-sdr-hf-reception).',
      },
      {
        type: 'note',
        text: 'Ten sam rozkład jest publikowany w oryginalnym źródle, eibispace.de, ale nie musisz niczego pobierać ręcznie; karta **EiBi** to te same dane, gotowe do użycia. Więcej list stacji i narzędzi znajdziesz w sekcji [Zasoby](/resources).',
      },
    ],
  },

  {
    slug: 'display-themes',
    title: 'Wyświetlacz i motywy: podświetlenie, motywy kolorystyczne i edytor motywów',
    description:
      'Reguluj jasność ekranu ATS Mini, wybierz wbudowany motyw kolorystyczny albo zaprojektuj własny w przeglądarce, w edytorze kolorów na żywo z eksportem i udostępnianiem.',
    section: 'display',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Ustaw jasność ekranu, wybierz wbudowany motyw kolorystyczny albo zaprojektuj i udostępnij własny z przeglądarki.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005009996057718',
        blurb:
          'Motyw dobrany pod czytelność łatwiej ocenić, gdy radio stoi pod kątem patrzenia.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Kolorowy ekran ATS Mini można konfigurować: jasność, wybór wbudowanych motywów kolorystycznych, a nawet w pełni własny motyw, który zaprojektujesz z przeglądarki.',
      },
      { type: 'h2', text: 'Jasność podświetlenia' },
      {
        type: 'p',
        text: 'Jasność reguluje się od przyciemnionej do pełnej przyciskami podświetlenia w górę i w dół. Zmniejszenie jej oszczędza baterię i mniej męczy oczy w nocy; zwiększenie pomaga w świetle dziennym.',
      },
      { type: 'h2', text: 'Wbudowane motywy kolorystyczne' },
      {
        type: 'p',
        text: 'Firmware zawiera kilka gotowych motywów: Default, Bluesky, eInk, Pager, Orange, Night, Phosphor, Space i Magenta. Sięgają od wysokokontrastowych wariantów dziennych po przygaszoną czerwień na czarnym tle do użytku nocnego. Przełączasz się między nimi w menu radia.',
      },
      { type: 'h2', text: 'Edytor motywów' },
      {
        type: 'p',
        text: 'Aplikacja idzie o krok dalej dzięki edytorowi motywów. Odczytuje bieżące kolory radia i pozwala zmienić każdy z nich próbnikiem kolorów, na bieżąco podglądając wynik na radiu. Gdy uzyskasz wygląd, który ci się podoba, wyeksportuj go do pliku albo wklej motyw udostępniony przez kogoś innego. To łatwy sposób na wymianę schematów kolorów z innymi posiadaczami.',
      },
      { type: 'h2', text: 'Układ i powiększenie (z menu urządzenia)' },
      {
        type: 'p',
        text: 'Menu samego radia oferuje też parę opcji wyświetlania, do których aplikacja dociera przez nawigację po menu: alternatywny **układ interfejsu** (na przykład większy wskaźnik sygnału) oraz tryb **powiększenia**, który powiększa wybraną pozycję menu dla czytelności.',
      },
      {
        type: 'note',
        text: 'Otwarcie edytora motywów przełącza radio w tryb edycji motywu; po skończeniu zamknij edytor, aby przywrócić normalną pracę.',
      },
    ],
  },

  {
    slug: 'rds',
    title: 'RDS i dodatki FM',
    description:
      'Co niesie FM poza dźwiękiem: nazwy stacji z RDS, radiotekst i zegar, plus regionalne ustawienie deemfazy, w ATS Mini i w trybie RTL-SDR aplikacji.',
    section: 'display',
    devices: ['ats-mini', 'rtl-sdr'],
    source: 'radio',
    summary:
      'Nazwy stacji, radiotekst i zegar na FM dzięki RDS, plus regionalne ustawienie deemfazy.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005012017197051',
        blurb:
          'RDS dekoduje się dopiero powyżej pewnego poziomu sygnału, więc długość teleskopu decyduje, które stacje pokażą nazwę.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005006202979809',
        blurb:
          'Przyklejenie teleskopu do czegoś stalowego i wycelowanie go często wypycha graniczną stację FM w czytelne RDS.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Na radiofonicznym paśmie FM wiele stacji wysyła obok dźwięku dodatkowe dane. ATS Mini potrafi dekodować te informacje **RDS** i pokazywać je na ekranie.',
      },
      { type: 'h2', text: 'Co pokazuje RDS' },
      {
        type: 'ul',
        items: [
          '**Nazwa stacji:** krótka nazwa nadawana przez nadawcę.',
          '**Radiotekst:** przewijana linia, często z bieżącym utworem lub audycją.',
          '**Typ programu:** znacznik gatunku, na przykład wiadomości, pop lub muzyka klasyczna.',
          '**Zegar:** radio może ustawić swój czas z zegara RDS stacji.',
        ],
      },
      {
        type: 'p',
        text: 'W menu radia wybierasz, które z nich wyświetlać, albo pokazujesz wszystkie.',
      },
      { type: 'h2', text: 'Deemfaza FM (ustaw dla swojego regionu)' },
      {
        type: 'p',
        text: 'Audycje FM podbijają wysokie tony przed nadaniem, a odbiornik musi to cofnąć o właściwą wartość: **50 µs** w Europie i większości świata, **75 µs** w obu Amerykach. Wybranie pasującej wartości w menu radia sprawia, że dźwięk FM brzmi naturalnie, a nie zbyt ostro lub głucho.',
      },
      { type: 'h2', text: 'W aplikacji' },
      {
        type: 'p',
        text: 'RDS jest rysowany na ekranie samego radia, więc sposobem na zobaczenie go w aplikacji jest [zrzut ekranu](/guides/screenshots-and-gallery) wyświetlacza. Opcje RDS i deemfazy znajdują się w menu radia, którym możesz sterować z przeglądarki przyciskami nawigacyjnymi Left / OK / Right. Firmware 2.45 dodało w menu RDS pozycję **Off** i poprawiło brakujące, ucięte albo pomieszane nazwy stacji i radiotekst, więc nazwa stacji pojawia się dopiero, gdy dotrze w całości.',
      },
      { type: 'h2', text: 'RDS z odbiornikiem RTL-SDR' },
      {
        type: 'p',
        text: 'W trybie RTL-SDR aplikacja sama dekoduje RDS i pokazuje go w zakładce **RDS** panelu wyjścia: nazwę stacji, radiotekst (z przyciskiem kopiowania), typ programu, kod PI, flagi informacji drogowych, muzykę albo mowę, zegar, częstotliwości alternatywne i powiązane stacje, a do tego linię jakości. Czyta aktywne VFO, gdy jest w trybie **WFM** i w przechwytywanym paśmie, a przechwytywanie musi mieć co najmniej 128 kHz szerokości, więc zmniejsz decymację, jeśli zakładka mówi, że jest za wąskie. W panelu **Radio** opcja **Region RDS** wybiera Europę (RDS) albo obie Ameryki (RBDS), które inaczej nazywają typy programów, albo Wył.; tam też ustawisz deemfazę. Podstawy opisuje [poradnik o obszarze roboczym](/guides/rtl-sdr-workspace-spectrum-vfos).',
      },
      {
        type: 'note',
        text: 'RDS istnieje tylko na FM. Na pasmach krótkofalowych stacje identyfikuje się na podstawie rozkładów nadawania; zobacz [przeglądarkę EiBi](/guides/eibi-schedule-browser).',
      },
    ],
  },

  {
    slug: 'screenshots-and-gallery',
    title: 'Zrzuty ekranu i galeria',
    description:
      'Przechwytuj wyświetlacz ATS Mini do przeglądarki, ręcznie lub automatycznie po każdej zmianie, przeglądaj galerię sesji i zapisuj obrazy.',
    section: 'capture',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Przechwytuj ekran radia do przeglądarki, automatycznie lub na żądanie, z galerią sesji, z której możesz zapisywać.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Zrzuty ekranu idą tym samym łączem USB — kabel z danymi to różnica między galerią a niczym.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Aplikacja potrafi przechwycić wyświetlacz radia i pokazać go w przeglądarce, co przydaje się do dokumentowania warunków na paśmie, ustawień albo ciekawego ekranu.',
      },
      { type: 'h2', text: 'Robienie zrzutu ekranu' },
      {
        type: 'p',
        text: 'Naciśnij przycisk zrzutu ekranu (lub klawisz **C**), a bieżący ekran radia pojawi się w aplikacji. Przez USB zajmuje to sekundę lub dwie. Przez Bluetooth jest znacznie wolniej, około pół minuty, ze względu na ilość danych, jaką może przenieść łącze bezprzewodowe.',
      },
      {
        type: 'p',
        text: 'Na oficjalnym firmware **2.41 lub nowszym** radio wysyła obraz w bardziej zwartej postaci, o połowę mniej danych przy tym samym obrazie, więc zrzut kończy się szybciej, najbardziej odczuwalnie przez Bluetooth. Niczego nie trzeba włączać: aplikacja wybiera zwartą postać na podstawie wersji firmware, którą radio zgłasza.',
      },
      { type: 'h2', text: 'Automatyczny zrzut ekranu' },
      {
        type: 'p',
        text: 'Włącz **Auto screenshot**, a aplikacja będzie przechwytywać wyświetlacz po każdej zmianie ustawienia, więc podgląd na ekranie pozostaje zsynchronizowany bez twojego udziału. Przy zmianie wieloetapowej, na przykład przeskoku przez kilka pasm, robi jedno przechwycenie, gdy radio się ustabilizuje, a nie po jednym na każdy krok.',
      },
      {
        type: 'p',
        text: 'Przy oficjalnym firmware **2.41 lub nowszym** podłączonym przez **USB** jest włączony już w chwili połączenia, bo zrzut trwa tam krótko, a pierwszy zrzut powstaje, gdy tylko radio prześle swój stan, bez czekania na twoją pierwszą zmianę. Przez Bluetooth albo na starszym firmware startuje wyłączony. Jeśli sam go wyłączysz, zostaje wyłączony do rozłączenia radia.',
      },
      { type: 'h2', text: 'Galeria' },
      {
        type: 'p',
        text: 'Przechwycone ekrany zbierają się w galerii sesji jako miniatury, każda ze znacznikiem czasu; otwórz dowolną, aby zobaczyć ją w pełnym rozmiarze i zapisać jako plik graficzny. Galeria przechowuje twoje najnowsze ujęcia.',
      },
      { type: 'h2', text: 'Kilka pułapek' },
      {
        type: 'ul',
        items: [
          'Zrzut ekranu **nie zadziała, gdy ekran radia śpi**, więc najpierw je obudź. Zobacz [Zarządzanie zasilaniem](/guides/power-battery-sleep).',
          'Przez Bluetooth nie wyzwalaj wielu przechwyceń jedno po drugim; daj każdemu czas na dokończenie.',
        ],
      },
      {
        type: 'note',
        text: 'Zrzuty ekranu to świetny sposób, aby pokazać dokładnie to, co wyświetla twoje radio, gdy prosisz o pomoc w [społeczności](/resources).',
      },
    ],
  },

  {
    slug: 'power-battery-sleep',
    title: 'Zarządzanie zasilaniem: bateria i uśpienie',
    description:
      'Odczytuj poziom baterii ATS Mini, poznaj tryby uśpienia i sposób, w jaki oszczędzają energię, i dowiedz się, dlaczego śpiący ekran blokuje zrzuty ekranu.',
    section: 'capture',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Odczytuj baterię, używaj trybów uśpienia do oszczędzania energii i wiedz, dlaczego śpiący ekran blokuje zrzuty ekranu.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Ładowanie i zdalne sterowanie USB dzielą jedno gniazdo, więc jeden sprawdzony kabel z danymi załatwia obie sprawy.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'ATS Mini działa na małym akumulatorze, a kilka ustawień pomaga jej wytrzymać dłużej między ładowaniami. (Jeśli twoje radio rozładowuje się nawet po wyłączeniu, to znana sprzętowa przypadłość wczesnych płytek V3, a nie kwestia ustawień; zobacz [wersje odbiornika](/gear/ats-mini-radio).)',
      },
      { type: 'h2', text: 'Poziom baterii' },
      {
        type: 'p',
        text: 'Radio pokazuje stan baterii na ekranie, a aplikacja raportuje napięcie baterii w [panelu statusu](/guides/reading-the-status-panel). Jedna osobliwość: gdy radio jest naładowane do pełna i wciąż podłączone do ładowania, odczyt napięcia nie jest pokazywany. Ładowanie radio sygnalizuje wtedy własną diodą.',
      },
      { type: 'h2', text: 'Uśpienie' },
      {
        type: 'p',
        text: 'Aby oszczędzać energię, radio może wygaszać wyświetlacz po okresie bezczynności, a ty możesz je uśpić lub obudzić z aplikacji (przyciski włączania i wyłączania uśpienia). Głębsze tryby uśpienia wyłączają więcej podzespołów i pobierają mniej prądu, co przydaje się, gdy chcesz, aby radio długo pracowało po cichu na baterii. W firmware 2.43 i nowszym ta pozycja menu nazywa się **Sleep Timer**.',
      },
      { type: 'h2', text: 'Off Timer i klasa wzmacniacza (firmware 2.43 i nowsze)' },
      {
        type: 'ul',
        items: [
          '**Settings → Off Timer** (2.43+) wyłącza radio po 5 do 240 minutach, przydatne, gdy zasypiasz przy słuchaniu. Żeby je znów uruchomić, przełącz wyłącznik zasilania. Od 2.44 krótkie przytrzymanie tej pozycji menu wyłącza radio od razu.',
          '**Settings → Amp Class** (2.48+) wybiera klasę AB (domyślnie) albo D dla wzmacniacza głośnika. Klasa D pobiera od 10 do 30 mA mniej, zależnie od głośności, ale przy słabych stacjach może dodać szumu.',
          'Odczyt baterii da się skalibrować względem multimetru na stronie WWW radia **Wi-Fi Config** (2.47+). Wpisz zmierzone napięcie albo 0, żeby wrócić do kalibracji fabrycznej. Aplikacja pokazuje to, co podaje radio, więc po kalibracji panel statusu też pokazuje prawdziwe napięcie.',
        ],
      },
      {
        type: 'p',
        text: 'Jest też korzyść dla odbioru. Wyświetlacz i jego podświetlenie emitują do odbiornika odrobinę szumu elektrycznego, więc wyłączenie ekranu może obniżyć poziom szumów i sprawić, że słaby sygnał będzie odrobinę łatwiejszy do usłyszenia.',
      },
      { type: 'h2', text: 'Dlaczego śpiący ekran ma znaczenie w aplikacji' },
      {
        type: 'p',
        text: 'Gdy ekran śpi, radio niczego nie rysuje, więc nie ma czego przechwycić i [zrzuty ekranu](/guides/screenshots-and-gallery) nie zadziałają, dopóki go nie obudzisz. Aplikacja o tym wie i nawet nie próbuje, więc śpiące radio niczego nie zablokuje.',
      },
      {
        type: 'note',
        text: 'Reset fabryczny (przytrzymanie enkodera przy włączaniu zasilania) to fizyczna czynność na samym radiu. Nie da się go wyzwolić zdalnie z aplikacji.',
      },
    ],
  },

  {
    slug: 'propagation-weather',
    title: 'Widżety propagacji i pogody',
    description:
      'Zobacz, które pasma HF są prawdopodobnie otwarte, zanim zaczniesz stroić: warunki słoneczne, dzienne i nocne oceny pasm oraz zjawiska VHF, plus lokalna pogoda, prosto w aplikacji.',
    section: 'advanced',
    devices: ['ats-mini'],
    source: 'app',
    summary:
      'Zobacz, które pasma HF są prawdopodobnie otwarte, zanim zaczniesz stroić: dane słoneczne, oceny pasm i lokalna pogoda, w aplikacji.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005002061156302',
        blurb:
          'Kiedy widżety pokazują otwarcie pasma, aktywna pętla zamienia je w słyszalne sygnały nawet w zaszumionym miejscu.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005006546131583',
        blurb:
          'Longwire to tani sposób, żeby wykorzystać otwarcia, które zapowiadają te liczby.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Odbiór fal krótkich zależy od stanu jonosfery, który zmienia się wraz ze Słońcem. Panel propagacji w aplikacji podsumowuje bieżące warunki, dzięki czemu możesz wybrać pasmo, które prawdopodobnie jest otwarte, zanim poświęcisz czas na strojenie.',
      },
      { type: 'h2', text: 'Warunki słoneczne' },
      {
        type: 'p',
        text: 'Panel pokazuje najważniejsze liczby pogody kosmicznej: strumień słoneczny, indeksy geomagnetyczne A i K, plamy słoneczne, aktywność rentgenowską, maksymalną częstotliwość użyteczną i aktywność zorzową. Praktyczna zasada: **wysoki strumień słoneczny przy niskim indeksie K** oznacza dobre warunki na falach krótkich; burza geomagnetyczna (wysokie K) potrafi położyć pasma.',
      },
      { type: 'h2', text: 'Warunki na pasmach jednym spojrzeniem' },
      {
        type: 'p',
        text: 'Obok surowych liczb panel ocenia każde pasmo HF w warunkach dziennych i nocnych oraz sygnalizuje zjawiska VHF, takie jak zorza, Sporadic-E i odbicia od śladów meteorów. To szybkie podsumowanie w stylu "gdzie słuchać właśnie teraz?".',
      },
      { type: 'h2', text: 'Lokalna pogoda' },
      {
        type: 'p',
        text: 'Jest też widżet lokalnej pogody (temperatura, wiatr, ciśnienie, zachmurzenie itd.) dla twojej lokalizacji, wygodny przy słuchaniu w terenie. Pobiera dane dopiero wtedy, gdy otworzysz panel i udostępnisz lokalizację.',
      },
      {
        type: 'note',
        text: 'Te wbudowane widżety to szybkie podsumowanie. Głębsze, interaktywne mapy i prognozy propagacji znajdziesz wśród narzędzi propagacyjnych w sekcji [Zasoby](/resources).',
      },
    ],
  },

  {
    slug: 'keyboard-shortcuts-terminal',
    title: 'Skróty klawiszowe i terminal',
    description:
      'Obsługuj całe ATS Mini z klawiatury i używaj dziennika w terminalu, aby widzieć, co robi aplikacja, i rozwiązywać problemy, gdy coś się psuje.',
    section: 'advanced',
    devices: ['ats-mini'],
    source: 'app',
    summary:
      'Steruj radiem w całości z klawiatury i używaj dziennika w terminalu, aby widzieć, co się dzieje, i rozwiązywać problemy.',
    body: [
      {
        type: 'p',
        text: 'Po połączeniu możesz sterować całym radiem z klawiatury i obserwować we wbudowanym terminalu, co robi aplikacja. Jedno i drugie przydaje się zaawansowanym użytkownikom i przy rozwiązywaniu problemów.',
      },
      { type: 'h2', text: 'Skróty klawiszowe' },
      {
        type: 'p',
        text: 'Klawisze strzałek stroją i zmieniają głośność; **Enter** to kliknięcie enkodera; a klawisze literowe obsługują pasmo, tryb, krok, szerokość pasma, AGC, podświetlenie, kalibrację, uśpienie, rejestrowanie logów i zrzuty ekranu. Naciśnij przycisk pomocy (lub **?**), aby w każdej chwili zobaczyć pełną mapę klawiszy. Skróty są ignorowane podczas pisania w polu tekstowym, więc nie zadziałają, gdy wpisujesz częstotliwość.',
      },
      { type: 'h2', text: 'Terminal' },
      {
        type: 'p',
        text: 'Zwijany terminal rejestruje działania aplikacji: kroki strojenia, wgrywanie, zrzuty ekranu, błędy, najnowsze na dole, z automatycznym przewijaniem. Możesz go wyczyścić albo wyeksportować do pliku tekstowego. Gdy coś nie działa jak trzeba, terminal zwykle pokazuje dlaczego.',
      },
      {
        type: 'note',
        text: 'Pusty panel statusu albo operacje, które "przekraczają limit czasu", niemal zawsze oznaczają, że strumień statusu radia został wyłączony. Naciśnij **T**, aby go włączyć z powrotem. Zobacz [Odczytywanie panelu statusu](/guides/reading-the-status-panel).',
      },
      {
        type: 'p',
        text: 'Te skróty dotyczą ATS Mini. Tryb RTL-SDR ma własny zestaw (N, W, A dla trybów, R do nagrywania, S dla skanera i więcej); naciśnij tam **?**, żeby go zobaczyć, albo przeczytaj [skróty klawiszowe w trybie RTL-SDR](/guides/rtl-sdr-keyboard-shortcuts).',
      },
    ],
  },

  {
    slug: 'firmware-versions',
    title: 'Wersje firmware: co odblokowuje 2.34+',
    description:
      'Jak aplikacja dostosowuje się do wersji firmware twojego ATS Mini i które funkcje (szybkie strojenie, Bluetooth i nowsze elementy sterowania) wymagają firmware 2.34 lub nowszego.',
    section: 'reference',
    devices: ['ats-mini'],
    source: 'reference',
    summary:
      'Jak aplikacja dostosowuje się do twojego firmware i które funkcje wymagają 2.34+ (szybkie strojenie, Bluetooth i więcej).',
    gear: [
      {
        gearSlug: 'ats-mini-radio',
        productId: '1005010439215966',
        blurb:
          'Każda wersja od V3 wzwyż działa na firmware 2.34+ — V4B dokłada sprzęt, nie lepszy odbiór.',
      },
      {
        gearSlug: 'ats-mini-radio',
        productId: '1005010779433985',
        blurb:
          'V3 nadal jest najtańszym wejściem w temat i przyjmuje ten sam firmware, który opisuje ta strona.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Wgrywanie firmware idzie przez port USB-C i po cichu nie udaje się na kablu tylko do ładowania.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Aplikacja odczytuje wersję firmware radia ze strumienia statusu i dostosowuje się automatycznie, więc zwykle nie musisz o tym myśleć. Ta strona jest na wypadek, gdybyś chciał wiedzieć, dlaczego jakaś funkcja jest lub nie jest dostępna. Mówi o **oficjalnym firmware** i jego numerach wersji; jeśli wgrałeś forka Monster albo firmware H. J. Berndta, przeczytaj [Alternatywny firmware](/guides/alternative-firmware).',
      },
      { type: 'h2', text: 'Co wymaga firmware 2.34 lub nowszego' },
      {
        type: 'ul',
        items: [
          'Sterowanie przez **Bluetooth LE**. Starszy firmware obsługuje tylko USB.',
          '**Szybkie strojenie**, czyli lądowanie na częstotliwości w jednym kroku zamiast wędrówki po skali. Zobacz [Strojenie](/guides/tuning-frequency-steps).',
          'Nowszy zestaw poleceń edytora motywów, którego używa aplikacja.',
        ],
      },
      {
        type: 'p',
        text: 'Jedna różnica działa w drugą stronę i jest to jedyne miejsce, w którym aktualizacja coś odbiera. **Zakres pasma CB.** Firmware poniżej 2.34 daje na wpisie pasma CB 25–30 MHz, a 2.34 i nowszy zawęża go do 25–28 MHz, więc po aktualizacji tracisz górny odcinek 28–30 MHz. Oba zakresy zmierzono tutaj na prawdziwym sprzęcie, 2.33 przeciw 2.38 — a README repozytorium firmware’u podaje to odwrotnie.',
      },
      {
        type: 'p',
        text: 'Na firmware 2.34 i nowszym zdalny interfejs USB jest też **domyślnie wyłączony**, więc włączasz go raz przez **USB Port → Ad hoc**. Zobacz [Podłączanie ATS Mini](/guides/connecting-usb-bluetooth).',
      },
      { type: 'h2', text: 'Co zmieniły kolejne wydania (2.41 do 2.48)' },
      {
        type: 'p',
        text: 'Po 2.42 protokół zdalny, którym mówi aplikacja, zachował swoje komendy i linię statusu, więc każde wydanie do 2.48 działa z aplikacją bez zmian. Co się zmieniło z punktu widzenia aplikacji:',
      },
      {
        type: 'ul',
        items: [
          '**2.41** wysyła [zrzuty ekranu](/guides/screenshots-and-gallery) jako surowe bajty, połowę danych starszej postaci tekstowej, więc zrzut przez USB trwa sekundę lub dwie.',
          '**2.42** daje każdej [komórce pamięci](/guides/memory-channels) nazwę do 9 znaków.',
          '**2.43** stroi SSB na stałej siatce co 28 kHz: linia statusu podaje teraz punkt siatki plus **BFO** do ±14 kHz, a aplikacja jak dotąd dodaje oba. Pierwsze uruchomienie po aktualizacji z 2.42 lub starszego przywraca domyślną zapisaną częstotliwość, tryb, krok, szerokość pasma i [kalibrację SSB](/guides/calibration-ssb) każdego pasma; komórki pamięci zostają. To wydanie poprawiło też niezawodność zdalnego sterowania przez USB i Bluetooth oraz dodało w menu radia sloty VFO A/B i Off Timer.',
          '**2.45** naprawiło brakujące, ucięte albo pomieszane nazwy stacji i tekst RDS oraz dodało w menu RDS pozycję Off. Zobacz [RDS i dodatki FM](/guides/rds).',
          '**2.46** poprawiło wyszukiwanie i skanowanie w radiach z własnymi łatkami DSP i zachowuje wyciszenie oraz blokadę szumów przy zmianie pasma i trybu.',
          '**2.47** i **2.48** dodały **CAT TS-2000** i **FM-DX** do menu USB Port, TCP Port i Bluetooth, dla programów sterujących radiem i programów FM-DX. Aplikacja potrzebuje **Ad hoc**: w dwóch pozostałych radio jej nie odpowiada. 2.47 przeniosło też stronę WWW radia pod **ats-mini.local** i pozwala zmienić nazwę radia, co zmienia też jego nazwę Bluetooth.',
        ],
      },
      {
        type: 'p',
        text: 'VFO A/B, Off Timer, przyspieszenie enkodera i ustawienia Wi-Fi istnieją tylko w radiu i na jego stronie WWW: protokół zdalny nie ma dla nich komend, więc aplikacja ich nie pokazuje ani nie zmienia. Ta strona nie wymaga logowania, dopóki go nie ustawisz, a własna sieć Wi-Fi radia nie ma hasła: zobacz [ostrzeżenie w poradniku o łączeniu](/guides/connecting-usb-bluetooth).',
      },
      { type: 'h2', text: 'Starszy firmware nadal działa' },
      {
        type: 'p',
        text: 'Na wcześniejszym firmware zdalne sterowanie przez USB, strojenie, pamięć, zrzuty ekranu i cała reszta działają. Aplikacja po prostu wraca do wolniejszego strojenia krok po kroku i ukrywa funkcje, których firmware nie potrafi. Tracisz wygodę, nie podstawową funkcjonalność. Podobnie ze sprzętem: starszy V3S obsługuje te same funkcje 2.34 co V4, a różnice między rewizjami opisuje poradnik [Wersje odbiornika ATS Mini](/gear/ats-mini-radio).',
      },
      { type: 'h2', text: 'Firmware inny niż oficjalny' },
      {
        type: 'p',
        text: 'Istnieją dwie alternatywy i aplikacja obsługuje obie: **fork Monster**, który rozbudowuje oficjalny firmware, oraz firmware **H. J. Berndta**, który jest osobnym projektem i w ogóle nie używa oficjalnego protokołu. Nie musisz mówić aplikacji, który masz — z jednym wyjątkiem, o który sama pyta. Co zmienia się na ekranie i które funkcje przetrwają zmianę, opisuje [Alternatywny firmware](/guides/alternative-firmware).',
      },
      { type: 'h2', text: 'Aktualizowanie firmware' },
      {
        type: 'p',
        text: 'Nowy firmware dodaje funkcje i poprawki. Ta strona ma własny [instalator firmware](/firmware), który zapisuje wydanie do radia przez USB prosto z przeglądarki: odczytuje typ pamięci PSRAM z układu, oznacza archiwum zbudowane dla płytki innego rodzaju i proponuje najpierw zrobić kopię obecnego obrazu. Poradnik [Wgrywanie firmware](/guides/installing-firmware) prowadzi przez to krok po kroku i opisuje też narzędzia desktopowe.',
      },
      {
        type: 'note',
        text: 'Nie wiesz, którą wersję masz? Jest pokazywana w [panelu statusu](/guides/reading-the-status-panel) po połączeniu.',
      },
    ],
  },

  {
    slug: 'alternative-firmware',
    title: 'Alternatywny firmware: Monster i Berndt',
    description:
      'Z jakim firmware ATS Mini działa ta aplikacja, dlaczego czasem prosi o potwierdzenie firmware’u i co zmienia się na ekranie po wgraniu forka Monster albo firmware’u H. J. Berndta.',
    section: 'reference',
    devices: ['ats-mini'],
    source: 'reference',
    summary:
      'Trzy firmware, z którymi rozmawia aplikacja, dlaczego pyta przed przełączeniem na jeden z nich i co się zmienia po wgraniu forka.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Wgrywanie każdego z tych firmware idzie przez port USB-C i po cichu nie udaje się na kablu tylko do ładowania.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Większość użytkowników korzysta z oficjalnego firmware’u i nigdy nie potrzebuje tej strony. Jest dla pozostałych: aplikacja rozpoznaje też **forka Monster** i osobny firmware napisany przez **H. J. Berndta** (hjberndt.de). Te trzy na tyle różnią się sposobem rozmowy przez kabel, że aplikacja zmienia to, co ci pokazuje — a w jednym przypadku najpierw pyta o zgodę. Oto co obsługuje, o co pyta i co znika z ekranu.',
      },
      { type: 'h2', text: 'Trzy firmware' },
      {
        type: 'table',
        columns: ['', 'Oficjalny', 'Fork Monster', 'Berndt'],
        rows: [
          [
            'Czym jest',
            'Firmware projektu, `esp32-si4732/ats-mini`',
            'Fork oficjalnego, dokładający funkcje na jego bazie',
            'Osobny projekt, nie fork — w ogóle nie używa protokołu oficjalnego firmware’u',
          ],
          [
            'Rozpoznawany samodzielnie',
            'Tak, po cichu',
            'Tak, po cichu',
            'Nie — aplikacja zawsze najpierw pyta',
          ],
          [
            'Odczyty statusu',
            'Pełne',
            'Zadeklarowane jako pełne, z kilkoma dodatkowymi polami w linii statusu; nigdy nie widziane na sprawnym radiu',
            'Brak. Ten firmware nie wysyła ramki statusu',
          ],
          [
            'Elementy sterowania w aplikacji',
            'Wszystkie',
            'Wszystkie plus dwa szybsze polecenia, które ma tylko ten fork',
            'Cztery i nic więcej',
          ],
          [
            'Sprawdzony na prawdziwym radiu',
            'Tak, dwie wersje',
            'Nie — patrz niżej',
            'Częściowo',
          ],
        ],
      },
      { type: 'h2', text: 'Czy muszę powiedzieć aplikacji, jaki mam firmware?' },
      {
        type: 'p',
        text: 'Zwykle nie. Oficjalny firmware i fork Monster same się przedstawiają w danych statusu, które radio nadaje, więc aplikacja włącza właściwy profil w chwili, gdy pierwsza ramka da się odczytać: bez banera, bez pytania, bez ustawiania czegokolwiek. Potwierdzono to tutaj na oficjalnym firmware **2.38** i **2.33**.',
      },
      {
        type: 'p',
        text: 'Panel połączenia wyraźnie rozdziela domysł od ustalenia. Nazywa firmware dopiero wtedy, gdy tożsamość jest naprawdę ustalona; wcześniej pisze **Firmware jeszcze nierozpoznany**, bo dopóki wykrywanie się nie skończy, aktywny profil jest ustawieniem domyślnym, a nie wnioskiem.',
      },
      {
        type: 'p',
        text: 'Wyjątkiem jest firmware Berndta. Aplikacja nigdy nie przełącza się na niego sama — każda droga do tego profilu prowadzi przez potwierdzenie, które klikasz, albo przez to, które już wcześniej dałeś dla tego samego radia.',
      },
      { type: 'h2', text: 'Dlaczego aplikacja prosi o potwierdzenie firmware’u i czy można się zgodzić?' },
      {
        type: 'p',
        text: 'Jeśli odpowiedzi radia wyglądają na Berndta, pojawia się baner **To wygląda na firmware H.J. Berndta** z przyciskiem **Przełącz na firmware Berndta**. W praktyce radio, które tu sprawdzano, pokazało zamiast tego baner **Brak odpowiedzi z radia** — radio, które tu sprawdzano, nie odpowiedziało nic na sondę aplikacji — więc drogą, którą pójdzie większość posiadaczy, będzie przycisk **To jednak firmware Berndta** na tamtym banerze. Aplikacja pyta, zamiast przełączyć się sama, bo ten firmware używa kilku tych samych znaków co oficjalny, a co one **tam** robią, w większości nie zostało ustalone. Jeden z nich udało się przeczytać w kodzie jednej z wersji Berndta od początku do końca i jest to ten najbardziej niepokojący: znak, którym aplikacja wysyła **w prawo**, wpisuje surowe kroki enkodera obrotowego. Błędny domysł nie skończyłby się przy tym głośnym błędem — ten firmware nie wysyła żadnego potwierdzenia, a na nierozpoznane dane nie odpowiada w ogóle, więc nic by o tym nie powiedziało.',
      },
      {
        type: 'p',
        text: 'Zgodzić się więc można bez obaw: potwierdzenie sprawia, że aplikacja staje się **ostrożniejsza**, a nie odważniejsza. Na profilu Berndta wysyła cztery polecenia i nic poza nimi, pojedynczo, i odmawia wszystkiego, co wymagałoby ich serii. Bardziej ryzykowny jest ten stan, w którym aplikacja wciąż uważa, że rozmawia z oficjalnym firmware.',
      },
      {
        type: 'note',
        text: 'Pytanie pada **raz na radio**, a nie raz na sesję czy kartę: odpowiedź zostaje zapamiętana dla tego konkretnego urządzenia. Potwierdziłeś przez pomyłkę? **To nie ten firmware?** w panelu połączenia czyści zapisany wybór, a przy następnym połączeniu wykrywanie zaczyna się od nowa.',
      },
      { type: 'h2', text: 'Kiedy aplikacja nie potrafi rozpoznać firmware’u' },
      {
        type: 'p',
        text: '**Brak odpowiedzi z radia** znaczy, że nie przyszło nic. Zwykle powodem jest wyłączone zdalne sterowanie w oficjalnym firmware, więc baner kieruje cię do **Settings → USB Port → Ad hoc** w odbiorniku. Aplikacja świadomie nie czyta ciszy jako egzotycznego firmware’u: powiedzieć posiadaczowi fabrycznego oprogramowania, że ma niemiecki firmware niszowego autora, to gorsza z dwóch pomyłek. Po tym werdykcie aplikacja wysyła jeszcze jedną nieszkodliwą parę znaków, `?;`. Radio z firmware 2.47 lub nowszym, którego port jest ustawiony na **CAT TS-2000**, odpowiada na nią jak transceiver Kenwood, a baner mówi wtedy **Radio jest w trybie CAT** i podpowiada przełączenie na Ad hoc.',
      },
      {
        type: 'p',
        text: '**Nierozpoznane odpowiedzi radia** znaczą, że coś odpowiedziało, ale nic nie pasuje. Żaden firmware nie zostaje wtedy wybrany ani przyjęty z góry. Baner pokazuje dokładnie te linie, które przysłało radio, żeby ktoś, kto rozpoznaje własny firmware, mógł z tym coś zrobić. W tym czasie wszystko, co wysyłasz, idzie pojedynczo, co około pięć sekund — to najwolniejsze tempo, jakiego wymaga którykolwiek z obsługiwanych firmware — a aplikacja nie wysyła nic z własnej inicjatywy.',
      },
      {
        type: 'p',
        text: 'Oba te banery mają dyskretny przycisk **To jednak firmware Berndta** właśnie dla takiego czytelnika. A jeśli radio potwierdzone wcześniej jako oficjalne zacznie odpowiadać tak, jak odpowiada Berndt, aplikacja zapyta ponownie, zamiast przełączyć się po cichu — USB identyfikuje rewizję płytki, a nie konkretny egzemplarz, więc bez tego pytania jedna odpowiedź przeszłaby na następne radio tej samej rewizji.',
      },
      { type: 'h2', text: 'Dlaczego po wgraniu innego firmware’u zniknęła część elementów sterowania?' },
      {
        type: 'p',
        text: 'Bo w firmware Berndta nie są obsługiwane, a aplikacja je usuwa, zamiast wyszarzać. Na radiu potwierdzonym jako Berndt **nie ma na stronie**: panelu pamięci, edytora motywu, kalibracji, uśpienia, skanera widma ani własnego panelu wyszukiwania stacji. Sprawdzono to na prawdziwym radiu.',
      },
      {
        type: 'p',
        text: 'Usunięcie jest wyborem celowym. Wyszarzony przycisk nadal przekazywałby swoje przypisanie polecenia do obsługi klawiatury i do każdego innego miejsca w aplikacji, więc naciśnięcie klawisza mogłoby wysłać znak, którego sam przycisk odmawia. Usunięcie elementu w całości zamyka jednym ruchem przycisk, skrót klawiaturowy i ścieżkę automatyzacji — dlatego lista skrótów w panelu pomocy też się skraca.',
      },
      {
        type: 'p',
        text: 'Pole częstotliwości w [panelu strojenia](/guides/tuning-frequency-steps) znika z tego samego powodu: nie ustalono polecenia, które wysyła ten firmware na konkretną częstotliwość, więc aplikacja nie ma czego wysłać. Odczyty, których firmware nie podaje, pokazują **—**, a nie **0**, żeby pustego pola nie dało się pomylić z pomiarem zerowym.',
      },
      { type: 'h2', text: 'Dlaczego ten firmware tak wolno przyjmuje kliknięcia?' },
      {
        type: 'p',
        text: 'To firmware, nie aplikacja. Konsola Berndta przyjmuje mniej więcej **jedno polecenie na pięć sekund**: jego własny kod bierze polecenie tylko wtedy, gdy połączenie milczało tyle czasu, a drugie wysłane w tym okienku zostaje pochłonięte bez odpowiedzi i bez błędu. Dlatego aplikacja rozsuwa każdy zapis, żeby się w to wpisać.',
      },
      {
        type: 'p',
        text: 'Na ekranie masz o tym notkę i odliczanie na żywo — **Następne polecenie za 4 s…**. Przyciski zostają klikalne, bo kliknięcie trafia do kolejki, a nie w pustkę. Czekać mogą najwyżej dwa polecenia; trzecie zostaje odrzucone komunikatem, zamiast dopisać się do kolejki. A zmiana, która wymagałaby serii — podniesienie głośności o kilkadziesiąt kroków albo przejechanie widma — jest odrzucana od razu, z podaniem kosztu, bo przy pięciu sekundach na krok trwałaby minutami i nie dałoby się jej odróżnić od zawieszenia.',
      },
      {
        type: 'note',
        text: 'Pięć sekund odczytano z kodu samego firmware’u, a aplikacja zostawia sobie na to niewielki zapas. To nie pomiar stoperem na radiu i jest to pierwsza liczba, która się zmieni, jeśli testy na sprzęcie pokażą, że da się ją skrócić.',
      },
      { type: 'h2', text: 'Wgrałem forka Monster i radio zachowuje się dziwnie' },
      {
        type: 'p',
        text: 'Prawie na pewno chodzi o wariant pamięci. ATS Mini bywa z dwoma rodzajami kości PSRAM — quad (QSPI) i octal (OSPI) — a Monster publikuje tylko wersję **octal**, więc na płytkę quad nie ma opublikowanego obrazu. Nie kończy się to czystą odmową. Na jedynym radiu, na którym ten projekt widział ten firmware w działaniu, **nie udało się zainicjować pamięci PSRAM**: radio wypisało na porcie szeregowym błąd, nie przysłało ani jednej ramki statusu i nie dało aplikacji niczego do sterowania. Najbardziej prawdopodobne wyjaśnienie to płytka quad z obrazem octal, bo tylko taki jest publikowany — ale rodzaj pamięci tamtej konkretnej płytki nigdy nie został ustalony. Tak czy inaczej da się to zobaczyć: ta linia błędu pojawia się w terminalu aplikacji jako zwykły odebrany tekst.',
      },
      {
        type: 'p',
        text: 'Rozwiązania nie ma w tej aplikacji. Żeby uruchomić Monstera na płytce z pamięcią quad, trzeba zbudować firmware ze źródeł z włączonym ustawieniem quad.',
      },
      {
        type: 'p',
        text: 'I właśnie dlatego ta strona nie obieca ci, że Monster działa. Aplikacja ma pełny profil Monstera — szerszą linię statusu, dodatkowe polecenia przywołania komórki pamięci i ustawienia parametru, 99 zapisywalnych komórek — ale napisano go z dokumentacji forka, a opublikowana wersja binarna nie uruchomiła się na dostępnym tutaj radiu. **Nic z tego nie zostało sprawdzone na działającym radiu z Monsterem.** Jedyne dane od Monstera, jakie ten projekt kiedykolwiek przechwycił, to lista opcji — i przyszła z tego radia, w którym kość pamięci już nie działała.',
      },
      { type: 'h2', text: 'Czy nadal mogę korzystać z pamięci, edytora motywu i skanera widma?' },
      {
        type: 'table',
        columns: ['', 'Oficjalny', 'Fork Monster', 'Berndt'],
        rows: [
          [
            'Komórki pamięci',
            '99, odczyt i zapis — sprawdzone w obie strony na radiu',
            'Zadeklarowane te same 99 i zapisywalne; niesprawdzone',
            'Nie. Aplikacja może poprosić radio o wypisanie pamięci, ale nie potrafi zapisać komórki',
          ],
          ['Edytor motywu', 'Tak', 'Zadeklarowany; niesprawdzony', 'Niedostępny'],
          [
            'Skaner widma',
            'Tak',
            'Zadeklarowany; niesprawdzony',
            'Niedostępny — nawet przejechanie 50 punktów szłoby ponad cztery minuty przy jednym poleceniu na pięć sekund',
          ],
          [
            'Zrzut ekranu',
            'Tak — na tutejszym radiu około czterech sekund przez USB',
            'Zadeklarowany; niesprawdzony',
            'Tak — przychodzi jako surowy obraz, na tutejszym radiu w około sześć sekund',
          ],
          [
            'Wyszukiwanie stacji, strojenie z EiBi',
            'Tak',
            'Zadeklarowane; niesprawdzone',
            'Niedostępne: oba wymagają polecenia strojenia, którego temu firmware nie udało się wykazać',
          ],
          [
            'Dziennik odbiorów',
            'Tak',
            'Zadeklarowany; niesprawdzony',
            'Jest, ale wpis zrobiony na tym firmware nie niesie częstotliwości, trybu ani pasma — tylko te fragmenty danych o sygnale, które radio akurat wysłało: dziennik wypełnia się z ramki statusu, a ten firmware jej nie wysyła',
          ],
        ],
      },
      {
        type: 'p',
        text: 'Wiersz o pamięci Berndta zasługuje na szczegóły, bo o to posiadacze pytają najpierw. Polecenie wypisujące pamięć i układ pojedynczego wiersza odtworzono z kodu samego firmware’u, instrukcja po instrukcji, i aplikacja potrafi na tej podstawie zdekodować wiersz. Ale **żadne radio z Berndtem nigdy takiego wiersza nie wypisało.** Każda próba kończyła się tutaj nagłówkiem wypisu i niczym więcej — również po zapisaniu dwóch stacji z własnego menu radia, czego nadal nie udało się wyjaśnić. Zapis jest zablokowany dodatkowo: tryb wsadowego wysyłania, który oferuje ten firmware, wymaga czasów, w które pięciosekundowe tempo aplikacji się nie wpisuje, a przerwane w połowie wysyłanie zostawiłoby pamięć radia częściowo nadpisaną. Ścieżki zapisu więc nie ma i nie będzie, dopóki nie zostanie to rozstrzygnięte na radiu, którego zawartości nie żal.',
      },
      { type: 'h2', text: 'Berndt: uczciwa reszta listy' },
      {
        type: 'ul',
        items: [
          '**Cztery elementy sterowania i żaden z nich nie używa znaku, którego użyłby oficjalny firmware**: zrzut ekranu, wypis pamięci, wypis listy stacji i przełącznik wysyłania danych. Wszystkie cztery odczytano z kodu samego firmware’u; dwa z nich odpowiedziały też na prawdziwym radiu.',
          '**Oba wypisy przychodzą jako surowy tekst** w panelu Terminal, który jest domyślnie zwinięty — rozwiń go, żeby przeczytać odpowiedź.',
          '**Przełącznik wysyłania danych to zawsze tylko przycisk, który naciskasz ty.** Aplikacja nigdy nie wysyła go sama, bo to polecenie przestawia własny strumień danych radia, a błędny domysł uciszyłby radio.',
          '**Zostaw prędkość połączenia na 115200.** Firmware Berndta w ogóle nie ma ustawienia prędkości. Tutejsze radio odpowiedziało natychmiast przy 115200, a przy 9600 było i głuche, i nieme. Liczba 9600, która krąży, pochodzi z dokumentacji samego autora firmware’u, nie z radia. Niższe prędkości zostają na liście w aplikacji, bo płytka podłączona przez układ mostka USB-szeregowy, a nie przez USB samego procesora, może zachować się inaczej.',
          '**Sterowanie po BLE na firmware Berndta jest niepotwierdzone.** Parowanie, sesja i rozłączanie działają, a aplikacja trzyma odpowiedź dla BLE osobno od tej dla USB, żeby potwierdzenie nie przeciekło między połączeniami. Ale przez całą sesję BLE nie wrócił z radia ani jeden bajt, więc zdalnego sterowania po Bluetooth na tym firmware ta strona nie będzie obiecywać.',
        ],
      },
      {
        type: 'p',
        text: 'Na oficjalnym firmware różnice, które wynikają z **numeru wersji**, a nie z samego firmware’u — szybkie strojenie, Bluetooth, zakres pasma CB — opisują [Wersje firmware](/guides/firmware-versions). O samym połączeniu mówi [Podłączanie ATS Mini](/guides/connecting-usb-bluetooth), a o znaczeniu odczytów [panel statusu](/guides/reading-the-status-panel).',
      },
      {
        type: 'p',
        text: 'Wgranie któregokolwiek z tych trzech do radia opisujemy osobno, bo zdobywa się je na trzy zupełnie różne sposoby: [Wgrywanie firmware](/guides/installing-firmware) dla oficjalnych wydań i [instalatora](/firmware) na tej stronie, [Wgrywanie forka Monster](/guides/installing-monster-firmware) dla projektu, który nie publikuje żadnych wydań, i [Wgrywanie firmware H. J. Berndta](/guides/installing-berndt-firmware) dla tego, który przychodzi jako jeden obraz ze strony autora. Przed każdym z nich zrób kopię zapasową — [Kopia zapasowa i odzyskiwanie firmware](/guides/firmware-backup-recovery).',
      },
    ],
    faqs: [
      {
        q: 'Z jakim firmware działa ATS Mini Controller?',
        a: 'Z trzema: z oficjalnym firmware esp32-si4732/ats-mini, z forkiem Monster i z osobnym firmware H. J. Berndta. Oficjalny firmware i fork Monster są rozpoznawane automatycznie z danych statusu, które nadaje radio. Firmware Berndta nigdy nie zostaje wybrany bez twojego potwierdzenia.',
      },
      {
        q: 'Czy muszę powiedzieć aplikacji, jaki firmware ma moje ATS Mini?',
        a: 'Nie. Aplikacja rozpoznaje to po tym, co przysyła radio. Jedynym wyjątkiem jest firmware Berndta, o który aplikacja pyta, zamiast przyjmować go sama — i pamięta twoją odpowiedź dla tego radia, więc pyta raz na radio, a nie raz na sesję.',
      },
      {
        q: 'Czy potwierdzenie firmware Berndta jest bezpieczne?',
        a: 'Tak. Potwierdzenie sprawia, że aplikacja staje się ostrożniejsza: na tym profilu wysyła tylko cztery polecenia, pojedynczo, i odmawia wszystkiego, co wymagałoby ich serii. Pyta najpierw, bo firmware Berndta używa części tych samych znaków co oficjalny, a co one tam robią, nie zostało ustalone — i bo ten firmware nigdy nie odpowiada, czy polecenie zostało przyjęte.',
      },
      {
        q: 'Dlaczego po wgraniu innego firmware zniknęły elementy sterowania?',
        a: 'Bo aplikacja usuwa elementy, których nie potrafi obsłużyć, zamiast je wyszarzać. Na firmware Berndta nie ma na stronie panelu pamięci, edytora motywu, kalibracji, uśpienia, skanera widma ani panelu wyszukiwania stacji, razem z ich skrótami klawiaturowymi. Własne przyciski radia nadal robią to wszystko.',
      },
      {
        q: 'Dlaczego aplikacja czeka około pięciu sekund między poleceniami na firmware Berndta?',
        a: 'Ten firmware przyjmuje mniej więcej jedno polecenie na pięć sekund i po cichu ignoruje wszystko wysłane w tym okienku, więc aplikacja rozsuwa swoje zapisy i pokazuje odliczanie. To nie usterka aplikacji ani połączenia.',
      },
      {
        q: 'Czy fork Monster działa na każdym ATS Mini?',
        a: 'Nie. Monster publikuje tylko wersję dla pamięci octal PSRAM, więc na płytkę z pamięcią quad nie ma opublikowanego obrazu, a rozwiązaniem jest tam zbudowanie firmware ze źródeł z włączoną pamięcią quad. Na jedynym radiu, na którym ten projekt widział ten firmware w działaniu, nie udało się zainicjować pamięci PSRAM: radio wypisało błąd przez port szeregowy i nie wysyłało danych statusu, więc zdalne sterowanie nie działało.',
      },
      {
        q: 'Czy aplikacja może zapisać stację w komórce pamięci na firmware Berndta?',
        a: 'Nie. Nie ma ścieżki zapisu. Aplikacja może poprosić radio o wypisanie pamięci i zna układ wiersza z kodu firmware’u, ale tryb wsadowego wysyłania, który oferuje ten firmware, wymaga czasów, w które tempo aplikacji się nie wpisuje, a przerwane wysyłanie nadpisałoby zapisane pamięci.',
      },
      {
        q: 'Jakiej prędkości połączenia użyć dla firmware Berndta?',
        a: '115200, czyli tej domyślnej w aplikacji. Ten firmware w ogóle nie ma ustawienia prędkości. Radio, które tu sprawdzano, odpowiadało przy 115200 i milczało przy 9600.',
      },
    ],
  },

  {
    slug: 'installing-firmware',
    title: 'Wgrywanie firmware do ATS Mini V3 i V4',
    description:
      'Której wersji firmware potrzebuje twoje ATS Mini V3 lub V4, jak odróżnić płytkę OSPI od QSPI i cztery sposoby wgrania, zaczynając od naszego instalatora.',
    section: 'firmware',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Trzy wersje, jak rozpoznać tę właściwą dla twojej płytki, adresy w pamięci flash i cztery sposoby wgrania.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Kabel tylko do ładowania zasili radio, ale nigdy nie pokaże go programatorowi — a kabel, który odejdzie w trakcie zapisu, to jedyna awaria wymagająca odzyskiwania.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Każde wydanie firmware ATS Mini to trzy archiwa, a tylko jedno z nich pasuje do twojego radia. Nic w samych obrazach nie mówi, które jest które, więc to właśnie wybór jest tą częścią, którą warto zrobić dobrze — samo wgranie jest łatwiejsze. [Instalator firmware](/firmware) na tej stronie odczytuje odpowiedź prosto z układu, a niepasujące archiwum zostaje odrzucone, chyba że świadomie to obejdziesz; ta strona tłumaczy, co dokładnie sprawdza i jak zrobić to samo ręcznie.',
      },
      { type: 'h2', text: 'Trzy archiwa, jedno twoje' },
      {
        type: 'p',
        text: 'Wydanie publikuje archiwum `ospi`, archiwum `qspi` i archiwum `lilygo-t-embed`. Każde rozpakowuje się do jednego katalogu o nazwie `ats-mini-v<wersja>-<wariant>` — na przykład `ats-mini-v2.38-ospi`. **Ta nazwa katalogu jest jedynym pewnym oznaczeniem tego, co jest w środku.**',
      },
      {
        type: 'p',
        text: 'I musi nim być, bo same obrazy prawie się nie różnią. Bootloader i tablica partycji są **bajt w bajt identyczne we wszystkich trzech archiwach** — sprawdzono to tutaj, porównując ich sumy kontrolne. Zmienia się wyłącznie `ats-mini.ino.bin`, czyli obraz aplikacji, i zmienia się o jakieś 2 kB konfiguracji sterownika PSRAM. Na tym polega cała różnica między wersjami — i dlatego luźnego pliku `.bin` oderwanego od swojego katalogu nie da się już powiązać ze sprzętem, dla którego powstał.',
      },
      {
        type: 'note',
        text: 'Archiwum `lilygo-t-embed` **nie** jest trzecim wariantem pamięci. Jest zbudowane dla LILYGO T-Embed SI4732, czyli innego odbiornika. Projekt firmware ostrzega, że wgranie go do ATS Mini może uszkodzić odbiornik, więc traktuj to archiwum jak cudze.',
      },
      { type: 'h2', text: 'OSPI czy QSPI: jak je rozróżnić' },
      {
        type: 'p',
        text: 'Dwie wersje dla ATS Mini różnią się tylko sposobem podłączenia pamięci PSRAM w module ESP32-S3: **octal (OSPI), 8 MB** albo **quad (QSPI), 2 MB**. Poza tym ta sama płytka, ten sam układ odbiorczy, ten sam wyświetlacz — i nic z zewnątrz ich nie odróżnia. Pytanie pada na tyle często, że w projekcie firmware istnieje osobny wątek dyskusji zatytułowany „OSPI vs QSPI: How can I see what I have?”.',
      },
      {
        type: 'p',
        text: '[Instalator](/firmware) robi to w drugim kroku: odczytuje pojemność pamięci PSRAM z eFuse układu i nazywa wersję, której potrzebuje płytka. Żeby sprawdzić ręcznie, uruchom `esptool flash-id` (na esptool 4.x `flash_id`) i przeczytaj linię `Features:`. **Odczyt 8 MB znaczy OSPI, odczyt 2 MB znaczy QSPI.** Pierwszy kierunek pochodzi od samego opiekuna firmware’u, z dyskusji #174 projektu: „Embedded PSRAM 8MB … is only available via OSPI”; drugi sprawdzono na radiu z pamięcią QSPI przy pisaniu tej strony — kod pojemności 2, zgłoszony jako `Embedded PSRAM 2MB`. Czytaj **pojemność**, nigdy producenta: ten sam ciąg (`AP_3v3`) pojawia się i przy 8 MB, i przy 2 MB, więc nie mówi nic o tym, której wersji potrzebujesz.',
      },
      {
        type: 'p',
        text: 'Jest jeszcze trzeci sposób, ale tylko po fakcie: na radiu, które się uruchamia, **Menu → Settings → About** pokazuje wartość PSRAM, a ta wartość jest niezerowa wtedy, gdy działająca wersja pasuje do sprzętu. Świetne do potwierdzenia, że trafiłeś; zupełnie bezużyteczne przy wybieraniu, bo wymaga działającego firmware’u.',
      },
      { type: 'h2', text: 'Wgrywanie z tej strony' },
      {
        type: 'p',
        text: '[Instalator firmware](/firmware) zapisuje firmware do radia przez kabel USB, prosto z przeglądarki, bez instalowania czegokolwiek. Potrzebuje tej samej przeglądarki co kontroler połączony przez USB i **kabla USB-C z transmisją danych** — zobacz [Podłączanie ATS Mini](/guides/connecting-usb-bluetooth). Pięć kroków:',
      },
      {
        type: 'ol',
        items: [
          '**Połącz przez USB.** Wybierasz port radia w oknie wyboru przeglądarki. Jeśli kontroler jest już połączony przez USB, to połączenie zostaje zamknięte, a port przekazany instalatorowi.',
          '**Rozpoznaj sprzęt.** Aplikacja odczytuje układ i pojemność jego pamięci PSRAM, po czym nazywa wersję, której potrzebuje ta płytka. Na tym kroku opiera się cała reszta.',
          '**Pobierz pasujące wydanie.** Jedno kliknięcie pobiera najnowszą oficjalną wersję dla twojej płytki, sprawdza ją z sumą SHA-256 opublikowaną przez projekt i wczytuje. Starsze wersje i ręczne pobranie są w tym samym kroku.',
          '**Wczytaj i sprawdź obraz.** Gotowe, jeśli użyto przycisku w kroku 3; inaczej wrzucasz tu pobrane archiwum. Aplikacja odczytuje wersję i wariant z nazwy katalogu i porównuje je z tym, co ustalił krok 2. Niezgodność zostaje odrzucona, chyba że świadomie ją obejdziesz.',
          '**Zrób kopię, potem zapisz.** Najpierw odczyt kopii obecnej zawartości pamięci, potem wybór między trzema plikami a obrazem scalonym, akceptacja ryzyka i zapis.',
        ],
      },
      {
        type: 'p',
        text: 'Archiwum jest czytane w przeglądarce i nigdzie nie trafia. Przez Bluetooth nie da się zrobić nic z tego: bootloader ESP32-S3 jest dostępny wyłącznie przez łącze szeregowe USB, więc radio musi wisieć na kablu.',
      },
      { type: 'h2', text: 'Dwie rzeczy do zrobienia po zakończeniu zapisu' },
      {
        type: 'p',
        text: 'Żadna nie jest opcjonalna, a pominięcie drugiej wygląda dokładnie jak nieudany zapis: radio działa, a aplikacja go nie widzi.',
      },
      {
        type: 'ol',
        items: [
          '**Wyłącz i włącz radio.** Instalator po zakończeniu zapisu prosi układ o samodzielny restart, ale ta prośba idzie linią sterującą, którą płytka musi mieć podłączoną — a nie każda ma. Tam, gdzie nie jest podłączona, prośba i tak kończy się powodzeniem, a radio po prostu zostaje na programatorze, dopóki go nie wyłączysz. Ciemny ekran po zapisie nie oznacza nieudanego zapisu.',
          '**Ustaw na radiu ponownie USB Port → Ad hoc.** Od firmware’u 2.34 interfejs zdalny USB jest domyślnie wyłączony. Zapis scalony zawsze kasuje to ustawienie, a trzyplikowy może je skasować. Dopóki go nie włączysz z powrotem, radio całkowicie ignoruje aplikację — zobacz [Podłączanie ATS Mini](/guides/connecting-usb-bluetooth).',
        ],
      },
      {
        type: 'note',
        text: 'Oba te zachowania zaobserwowano na prawdziwym radiu przy pisaniu tej strony, na płytce bez podłączonej linii resetu.',
      },
      { type: 'h2', text: 'Co i gdzie trafia' },
      {
        type: 'p',
        text: 'W archiwum jest `CHANGELOG.md` i cztery obrazy. Wgrywasz **albo** pierwsze trzy pod ich własnymi adresami, **albo** sam czwarty — nigdy jedno i drugie.',
      },
      {
        type: 'table',
        columns: ['Plik', 'Adres w pamięci flash', 'Co to jest'],
        rows: [
          ['`ats-mini.ino.bootloader.bin`', '`0x0`', 'Bootloader'],
          ['`ats-mini.ino.partitions.bin`', '`0x8000`', 'Tablica partycji'],
          ['`ats-mini.ino.bin`', '`0x10000`', 'Sam firmware'],
          ['`ats-mini.ino.merged.bin`', '`0x0`', 'Trzy powyższe połączone w jeden obraz'],
        ],
      },
      {
        type: 'p',
        text: 'Ten wybór to nie tylko kwestia wygody. Obraz scalony ma **8 MB**, z czego około **6,3 MB to wypełnienie** — właściwych danych jest jakieś 1,7 MB. Zapis obejmuje całą kość pamięci, łącznie z obszarem, w którym radio trzyma swoje ustawienia, więc **zapis scalony zawsze je kasuje**. Zapis trzech plików przesyła tylko właściwe dane, mniej więcej 1,7 MB, i nie rusza niczego poza tymi trzema obszarami, więc **twoje ustawienia zwykle przeżywają**.',
      },
      {
        type: 'note',
        text: '„Zwykle” to uczciwe słowo i jest to też słowo źródła: dokumentacja firmware mówi, że przy trzech plikach ustawienia odbiornika **mogą** zostać skasowane w niektórych wersjach. Traktuj ich przetrwanie jako premię, a nie gwarancję, i zapisz sobie to, czego nie chciałbyś wprowadzać drugi raz.',
      },
      { type: 'h2', text: 'Bez tej strony' },
      {
        type: 'p',
        text: 'Projekt firmware opisuje trzy własne drogi i wszystkie trzy oczekują tych samych plików pod tymi samymi adresami. Skorzystaj z jednej z nich, jeśli wolisz pracować narzędziem, którego używają autorzy firmware’u — a z dwóch ostatnich, jeśli twoja przeglądarka w ogóle nie ma Web Serial.',
      },
      {
        type: 'dl',
        items: [
          {
            term: 'esptool-js, w przeglądarce',
            desc: 'Własny programator webowy Espressifa pod adresem `espressif.github.io/esptool-js`. Połącz, dodaj pliki pod ich adresami, naciśnij **Program** i poczekaj na `Leaving... Hard resetting via RTS pin...` w logu. Windows, macOS i Linux; potrzebna jest przeglądarka z Web Serial, tak jak tutaj.',
          },
          {
            term: 'Flash Download Tool, na Windowsie',
            desc: 'Narzędzie desktopowe Espressifa. Chip Type **ESP32-S3**, WorkMode **Develop**, LoadMode **UART**; dodaj pliki, zaznacz pole przy każdym z nich, ustaw port COM i naciśnij **START**. Koniec następuje, gdy w logu pojawi się `is stub and send flash finish`.',
          },
          {
            term: 'esptool.py, z wiersza poleceń',
            desc: 'Jedno polecenie z `--chip esp32s3` i `--baud 921600`, a za nim adresy i nazwy plików. Dokumentacja firmware’u podaje gotową linię i dla trzech plików, i dla obrazu scalonego.',
          },
        ],
      },
      {
        type: 'p',
        text: 'Niezależnie od wybranego narzędzia wyłącz potem radio i włącz je z powrotem, a następnie sprawdź wersję w **Menu → Settings → About** — i przy okazji tę niezerową wartość PSRAM.',
      },
      { type: 'h2', text: 'Zanim cokolwiek zapiszesz' },
      {
        type: 'ul',
        items: [
          '**Zrób kopię zapasową.** To jedyna droga powrotu do firmware’u, który radio ma teraz, a zrobić ją można tylko póki radio działa. Opisuje to [Kopia zapasowa i odzyskiwanie firmware](/guides/firmware-backup-recovery).',
          '**Użyj kabla z transmisją danych i pilnuj zasilania.** Przerwany zapis to ta awaria, która zamienia pięciominutową robotę w odzyskiwanie.',
          '**Sprawdź, czy na płytce są przyciski BOOT i RESET** — zanim zaczniesz, nie po fakcie. Z nimi zmuszenie radia do słuchania programatora to sekwencja dwóch przycisków; bez nich jest znacznie mniej przyjemnie.',
          '**Nie wgrywaj archiwum T-Embed** do ATS Mini.',
        ],
      },
      {
        type: 'p',
        text: 'Co nowa wersja faktycznie dla ciebie zmienia, opisują [Wersje firmware](/guides/firmware-versions) — próg 2.34 dla Bluetootha i szybkiego strojenia oraz zakres pasma CB, który po jego przekroczeniu robi się **węższy**. Jeśli rozważasz coś innego niż oficjalny firmware, zacznij od poradnika [Alternatywny firmware](/guides/alternative-firmware).',
      },
    ],
    faqs: [
      {
        q: 'Skąd mam wiedzieć, czy moje ATS Mini potrzebuje firmware OSPI czy QSPI?',
        a: 'Decyduje pamięć PSRAM w module ESP32-S3. Odczyt 8 MB oznacza wersję OSPI, a odczyt 2 MB wersję QSPI; oba kierunki sprawdzono na prawdziwych radiach. Czytaj pojemność, a nie producenta, bo ten sam ciąg pojawia się przy obu rozmiarach. Instalator na tej stronie odczytuje pojemność z układu i mówi, na którą wersję ona wskazuje. Ręcznie: uruchom esptool flash-id, a na esptool 4.x flash_id, i przeczytaj linię Features. Na radiu, które się uruchamia, Menu → Settings → About pokazuje niezerową wartość PSRAM wtedy, gdy działająca wersja pasuje do sprzętu.',
      },
      {
        q: 'Czy da się poznać, dla którego wariantu jest dany plik .bin?',
        a: 'Nie. Bootloader i tablica partycji są bajt w bajt identyczne we wszystkich trzech archiwach wydania, a obraz aplikacji różni się tylko o jakieś 2 kB konfiguracji PSRAM. Nazwa katalogu w archiwum wydania, na przykład ats-mini-v2.38-ospi, jest jedynym pewnym oznaczeniem — dlatego luźnego pliku .bin oderwanego od tego katalogu żadne narzędzie nie porówna z twoim sprzętem.',
      },
      {
        q: 'Czy wgranie nowego firmware skasuje moje komórki pamięci i ustawienia?',
        a: 'Obraz scalony zawsze je kasuje: obejmuje całą kość pamięci, łącznie z obszarem, w którym radio trzyma ustawienia. Zapis trzech plików przesyła tylko bootloader, tablicę partycji i firmware, więc ustawienia zwykle przeżywają — ale dokumentacja firmware zaznacza, że w niektórych wersjach mimo to mogą zostać skasowane, więc traktuj to jako prawdopodobne, a nie pewne.',
      },
      {
        q: 'Jakie są adresy do wgrania firmware ATS Mini?',
        a: 'Bootloader idzie pod 0x0, tablica partycji pod 0x8000, a sam firmware pod 0x10000. Oficjalne archiwa zawierają też boot_app0.bin pod 0xe000, który sprawia, że radio uruchamia właśnie wgrany firmware, nawet jeśli wcześniejsza aktualizacja przez Wi-Fi zostawiła je startujące z drugiego slotu aplikacji; instalator zapisuje go razem z trzema plikami. Obraz scalony, który zawiera wszystkie trzy, idzie sam pod 0x0. Wgrywa się albo trzy osobne pliki, albo obraz scalony, nigdy jedno i drugie.',
      },
      {
        q: 'Do czego służy archiwum lilygo-t-embed?',
        a: 'Do odbiornika LILYGO T-Embed SI4732, który jest osobnym urządzeniem, a nie trzecim wariantem pamięci w ATS Mini. Projekt firmware ostrzega, że wgranie go do ATS Mini może uszkodzić odbiornik, więc nigdy nie należy go tam używać.',
      },
      {
        q: 'Czy muszę coś instalować, żeby wgrać firmware do ATS Mini?',
        a: 'Nie. Instalator na tej stronie i esptool-js od Espressifa działają w przeglądarce przez kabel USB i nie wymagają instalacji. Są też narzędzia desktopowe — Flash Download Tool na Windowsie i esptool.py z wiersza poleceń — które zapisują dokładnie te same pliki pod dokładnie tymi samymi adresami.',
      },
    ],
  },

  {
    slug: 'firmware-backup-recovery',
    title: 'Kopia zapasowa i odzyskiwanie firmware',
    description:
      'Radio nie uruchamia się po wgraniu firmware: co robić i w jakiej kolejności. Dalej: jak zrobić pełną kopię zapasową przed zapisem, jak ją przywrócić i jak wygląda nieudany zapis.',
    section: 'firmware',
    devices: ['ats-mini'],
    source: 'both',
    summary:
      'Najpierw odzyskiwanie — jak doprowadzić radio, które się nie uruchamia, do stanu, w którym da się je zaprogramować. Potem kopie zapasowe i ich przywracanie.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Zanim obwinisz firmware: kabel tylko do ładowania to najczęstszy powód, dla którego radio przestaje pokazywać się jako port szeregowy.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Jeśli twoje radio przestało się uruchamiać, czytaj tę stronę od tego miejsca w dół. Wyjaśnienia są dalej; najpierw kroki.',
      },
      { type: 'h2', text: 'Radio nie uruchamia się po wgraniu firmware' },
      {
        type: 'p',
        text: 'Zacznij od najmniej drastycznego. ESP32-S3, który nie potrafi uruchomić swojej aplikacji, nadal odpowiada programatorowi, bo ta część, która z programatorem rozmawia, siedzi w **ROM-ie samego układu**, a nie w firmware, który właśnie zapisałeś. Dlatego nieudany zapis prawie zawsze da się naprawić tym samym narzędziem, które go spowodowało.',
      },
      {
        type: 'ol',
        items: [
          '**Zostaw radio podłączone i włączone i zapisz jeszcze raz.** Przerwany zapis zostawia niekompletny firmware, a nie uszkodzony układ. Jeśli port nadal jest widoczny, w większości przypadków to wystarcza.',
          '**Zapisz kompletny obraz zamiast trzech plików.** Użyj obrazu scalonego pod `0x0` albo swojej kopii zapasowej. Kompletny obraz zastępuje wszystko, co częściowy zapis mógł uszkodzić, łącznie z bootloaderem.',
          '**Jeśli komputer nie widzi już portu szeregowego**, wprowadź radio w tryb odzyskiwania ręcznie — następna sekcja — i zapisz ponownie.',
          '**Jeśli port pojawia się i znika**, to pętla restartów i właśnie dla niej istnieje tryb odzyskiwania. Nie próbuj w kółko zapisywać w takim stanie; najpierw wymuś tryb odzyskiwania.',
        ],
      },
      {
        type: 'note',
        text: 'Nie uruchamiaj drugiego zapisu po pierwszym, który zakończył się powodzeniem. Jeśli narzędzie mówi, że firmware został zapisany i nie powiódł się wyłącznie automatyczny restart, obraz już tam jest — wyłącz i włącz radio ręcznie.',
      },
      { type: 'h2', id: 'forcing-recovery-mode-by-hand', text: 'Ręczne wymuszenie trybu odzyskiwania' },
      {
        type: 'p',
        text: 'Najpierw zajrzyj na płytkę. Część płytek ATS Mini ma wlutowane przyciski **BOOT i RESET**, część ma tylko **BOOT**, a część nie ma żadnego. Od tego zależy, która z poniższych sekwencji jest twoja.',
      },
      {
        type: 'p',
        text: '**Z obydwoma przyciskami:** włącz odbiornik, podłącz go przez USB, naciśnij i przytrzymaj **BOOT**, naciśnij **RESET**, puść **BOOT**.',
      },
      {
        type: 'p',
        text: '**Z samym BOOT:** podłącz odbiornik przez USB, naciśnij i przytrzymaj **BOOT**, włącz odbiornik, puść **BOOT**.',
      },
      {
        type: 'p',
        text: '**Bez przycisku BOOT:** jeśli na płytce są pola lutownicze, krótkie zwarcie ich robi to samo co przycisk. Jeśli nie ma nawet pól, odpowiedź samego projektu firmware brzmi: zewrzeć nóżkę 27 (`GPIO0`) układu ESP32-S3 do masy i w ten sposób udać naciśnięcie. Tak czy inaczej otwierasz obudowę i dotykasz płytki pod napięciem, czyli robisz krok, którego nie robi się od niechcenia — ale jest to udokumentowana droga.',
      },
      {
        type: 'p',
        text: 'W trybie odzyskiwania radio nie robi nic z własnej woli: nie uruchamia wtedy swojego firmware’u, więc ciemny albo zamrożony ekran nie jest awarią. Liczy się komputer — powinien pokazać port szeregowy, a programator połączyć się z nim normalnie.',
      },
      { type: 'h2', text: 'Co właściwie robią BOOT i RESET' },
      {
        type: 'p',
        text: 'RESET restartuje procesor. BOOT przytrzymany w chwili restartu każe procesorowi wystartować tryb pobierania z ROM-u zamiast firmware’u z pamięci flash. Żaden z nich niczego nie naprawia. To, co dają, to **gwarancja**, że układ słucha programatora, zamiast próbować uruchomić uszkodzony obraz.',
      },
      {
        type: 'p',
        text: 'Ta gwarancja jest powodem, dla którego płytka bez tych przycisków jest bardziej ryzykowna. Bez nich zależysz od tego, czy narzędzie do wgrywania samo namówi układ na tryb pobierania przez łącze USB, a to działa, dopóki układ się zachowuje. Kiedy przestaje — obraz, który wysypuje się, zanim USB zdąży ruszyć, albo pętla restartów gubiąca port — nie ma przycisku, na który można się wycofać, i zostaje zwieranie nóżki we wnętrzu obudowy. Warto wiedzieć, jaką masz płytkę, **zanim** ją zaprogramujesz, a nie w trakcie ratowania.',
      },
      { type: 'h2', text: 'Kopia zapasowa przed zapisem' },
      {
        type: 'p',
        text: 'Kopia zapasowa to tutaj wierna, bajt w bajt kopia całej **8 MB** pamięci flash radia: bootloader, tablica partycji, firmware i wszystko, co radio trzyma pomiędzy nimi. Jest kompletnym obrazem — i to właśnie czyni ją kompletną drogą powrotu.',
      },
      {
        type: 'p',
        text: 'W [instalatorze firmware](/firmware) to pierwsza połowa kroku 5, **Najpierw odczytaj kopię obecnego firmware’u**, i jest domyślnie włączona. Odczyt całych 8 MB trwa kilka minut; na koniec dostajesz plik do pobrania. Zapisz go tam, gdzie go później znajdziesz — nazwa pliku zawiera datę, a kopia, której nie umiesz odnaleźć, nie jest kopią.',
      },
      {
        type: 'p',
        text: 'Ręcznie to samo odczytuje `esptool.py` poleceniem `read_flash 0x0 ALL` przy `--baud 921600`. Dokumentacja projektu firmware podaje pełne polecenie.',
      },
      {
        type: 'note',
        text: 'Kopię zapasową można zrobić tylko wtedy, gdy radio jeszcze działa. Po nieudanym zapisie nie ma już czego kopiować. To jedyny krok w całym procesie, którego nie da się zrobić później.',
      },
      { type: 'h2', text: 'Przywracanie kopii zapasowej' },
      {
        type: 'p',
        text: 'Kopia zapasowa jest kompletnym obrazem, więc trafia pod `0x0`, dokładnie tak jak scalony obraz wydania. Nie ma osobnej procedury przywracania ani specjalnego narzędzia.',
      },
      {
        type: 'p',
        text: 'W [instalatorze](/firmware) zaznacz w kroku 4 **Mam surowy obraz .bin zamiast archiwum wydania** i wczytaj plik. Aplikacja odczytuje nagłówek samego obrazu, rozpoznaje kompletny obraz i proponuje `0x0`. Nie jest w stanie sprawdzić luźnego `.bin` pod kątem twojego sprzętu — w takim pliku nie ma żadnego oznaczenia wariantu — więc prosi o potwierdzenie, że mimo to chcesz go zapisać. Twoja własna kopia z tego samego radia to najbardziej oczywisty powód, żeby się zgodzić.',
      },
      {
        type: 'p',
        text: 'Ręcznie jest to `write_flash` pod `0x0` z plikiem kopii, i to polecenie dokumentacja projektu firmware również podaje.',
      },
      { type: 'h2', text: 'Jak wygląda nieudany zapis' },
      {
        type: 'p',
        text: 'Wygląda jak pasek postępu, który się zatrzymuje, i błąd. Nie wygląda jak eksplozja, a radio nic ci nie powie — nic w radiu nie wie, że zapis został przerwany w połowie. Trzy przypadki, które instalator rozdziela, warto od siebie odróżniać, bo wymagają przeciwnych reakcji:',
      },
      {
        type: 'dl',
        items: [
          {
            term: 'Zapis się nie zakończył',
            desc: 'Radio może się nie uruchomić, dopóki coś nie zostanie zapisane do końca, ale nadal jest podłączone i nadal słucha. Zapisz ponownie albo zapisz swoją kopię zapasową. To typowa awaria, z której da się wyjść.',
          },
          {
            term: 'Zapisane, ale restart się nie powiódł',
            desc: 'Firmware już tam jest. Nie powiódł się wyłącznie automatyczny restart. Wyłącz i włącz radio ręcznie. **Nie wgrywaj go drugi raz.**',
          },
          {
            term: 'Nie powiódł się odczyt kopii',
            desc: 'Nic nie zostało zapisane. Radio jest dokładnie takie, jak przed rozpoczęciem, więc nie ma czego odzyskiwać — po prostu zacznij od nowa.',
          },
        ],
      },
      { type: 'h2', text: 'Kiedy to nie firmware' },
      {
        type: 'p',
        text: 'Kilka awarii wygląda jak martwe radio, choć nim nie jest. Zanim założysz najgorsze:',
      },
      {
        type: 'ul',
        items: [
          '**Kabel USB tylko do ładowania** zasila radio i nie pokazuje komputerowi niczego. To najczęstsza przyczyna „port zniknął”.',
          '**Hub USB** między radiem a komputerem. Spróbuj portu w samym komputerze, zwłaszcza jeśli połączenie działa przy wolnej prędkości, ale nie chce przyspieszyć do transferu.',
          '**Nie ten port.** Jeśli narzędzie zgłasza, że płytka nie jest układem ESP32-S3, wybrałeś jakieś inne urządzenie szeregowe USB — z radiem wszystko w porządku.',
          '**Śpiące albo wyłączone radio** nie odpowiada na nic. Obudź je przed połączeniem.',
          '**Układ odpowiada, ale jego pamięć flash nie.** To akurat nie jest problem kabla i wymiana kabla nic nie da; to wskazuje na płytkę samego radia.',
        ],
      },
      {
        type: 'p',
        text: 'Kiedy radio znów działa, poradnik [Wgrywanie firmware](/guides/installing-firmware) opisuje warianty, adresy i wybór między zapisem trzech plików a scalonym, a [instalator](/firmware) zrobi rozpoznanie za ciebie.',
      },
    ],
    faqs: [
      {
        q: 'Moje ATS Mini nie uruchamia się po wgraniu firmware — czy to koniec?',
        a: 'Prawie na pewno nie. Ta część układu, która rozmawia z programatorem, siedzi we własnym ROM-ie ESP32-S3, a nie w firmware, który właśnie został zapisany, więc do radia, które nie potrafi uruchomić firmware, nadal da się pisać. Spróbuj zapisać ponownie i zapisz kompletny obraz — plik scalony albo swoją kopię zapasową — zamiast trzech osobnych plików.',
      },
      {
        q: 'Jak wprowadzić ATS Mini w tryb odzyskiwania?',
        a: 'Jeśli płytka ma oba przyciski: włącz radio, podłącz je przez USB, naciśnij i przytrzymaj BOOT, naciśnij RESET, po czym puść BOOT. Jeśli ma tylko BOOT: podłącz radio przez USB, naciśnij i przytrzymaj BOOT, włącz radio, po czym puść BOOT. W trybie odzyskiwania ekran zostaje ciemny i tak ma być — radio nie uruchamia wtedy własnego firmware.',
      },
      {
        q: 'Co zrobić, jeśli moja płytka ATS Mini nie ma przycisku BOOT?',
        a: 'Udokumentowana przez projekt firmware odpowiedź brzmi: zewrzeć nóżkę 27 układu ESP32-S3, czyli GPIO0, do masy i tym udać naciśnięcie przycisku. Wymaga to otwarcia obudowy. To też powód, dla którego płytka bez tych przycisków jest bardziej ryzykowna przy wgrywaniu: tracisz pewny sposób na zmuszenie układu, żeby słuchał programatora.',
      },
      {
        q: 'Ile zajmuje kopia zapasowa firmware ATS Mini?',
        a: '8 MB, bo jest to wierna kopia całej kości pamięci flash, a nie samego firmware. Odczyt przez USB trwa kilka minut.',
      },
      {
        q: 'Czy mogę przywrócić kopię zapasową instalatorem na tej stronie?',
        a: 'Tak. Kopia zapasowa jest kompletnym obrazem, więc wczytuje się ją przez opcję surowego pliku .bin w kroku 4 i zapisuje pod 0x0. Aplikacja ustala to z nagłówka samego obrazu. Nie potrafi zweryfikować luźnego .bin względem twojego sprzętu, bo taki plik nie ma żadnego oznaczenia wariantu, więc prosi o potwierdzenie przed zapisem.',
      },
    ],
  },

  {
    slug: 'installing-monster-firmware',
    title: 'Wgrywanie forka Monster',
    description:
      'Fork Monster firmware’u ATS Mini nie publikuje żadnych wydań, ale gotowe binaria istnieją — w katalogu, o którym jego README nie wspomina. Co tam jest, na czym to działa i jak to wgrać.',
    section: 'firmware',
    devices: ['ats-mini'],
    source: 'reference',
    summary:
      'Żadnych wydań, za to trzy gotowe obrazy wrzucone do repozytorium. Gdzie są, na czym działają i co może z nimi zrobić ta aplikacja.',
    body: [
      {
        type: 'p',
        text: 'Fork Monster (`Ho52198/ats-mini-monster`) rozbudowuje oficjalny firmware i ma tę samą licencję MIT co jego rodzic. Co robi aplikacja, gdy ten firmware już działa — szersza linia statusu, dodatkowe polecenia i spore zastrzeżenie do tego wszystkiego — opisuje [Alternatywny firmware](/guides/alternative-firmware). Ta strona jest o wgraniu go do radia, czyli o tej niewygodnej części.',
      },
      { type: 'h2', text: 'Żadnych wydań, ale binaria są' },
      {
        type: 'p',
        text: 'Repozytorium nie publikuje **żadnych wydań ani nawet tagów**. Nie ma nic do pobrania ze strony wydań, a lista wydań w [instalatorze](/firmware) nie ma czego znaleźć — czyta wyłącznie oficjalny projekt firmware.',
      },
      {
        type: 'p',
        text: 'Gotowe obrazy mimo to istnieją. Trzy z nich są wrzucone wprost do repozytorium, do katalogu `flash/` w gałęzi domyślnej: `ats-mini.ino.bootloader.bin`, `ats-mini.ino.partitions.bin` i `ats-mini.ino.bin`. To te same trzy pliki, które zawiera oficjalne archiwum wydania, bez obrazu scalonego i bez changelogu. README nie wspomina o tym katalogu, co zapewne tłumaczy, dlaczego większość ludzi wnioskuje, że nie ma czego pobierać.',
      },
      {
        type: 'p',
        text: 'Obok leży mały `manifest-full.json` z adresami zapisu — `0x0`, `0x8000` i `0x10000`, czyli tym samym układem co w oficjalnym firmware — oraz z nazwą wersji. **Przeczytaj ten plik, zanim cokolwiek wgrasz**: to jedyne miejsce, w którym fork podaje, z której oficjalnej wersji został zbudowany. W chwili pisania tego tekstu było tam `2.33+monster`, czyli punktem wyjścia jest starsze oficjalne wydanie, a nie najnowsze.',
      },
      {
        type: 'p',
        text: 'W tym samym katalogu leży też strona instalatora webowego `index.html`, ale GitHub Pages nie jest dla tego repozytorium włączone, więc nigdzie ona nie działa. To plik, który musiałbyś sam gdzieś postawić, a nie link, który można otworzyć.',
      },
      { type: 'h2', text: 'Jedna wersja, i to ta dla pamięci octal' },
      {
        type: 'p',
        text: 'Jest jeden komplet plików binarnych i jest zbudowany dla pamięci **octal PSRAM**. Uruchomienie go na niewłaściwej płytce nie kończy się czystą odmową. Na jedynym radiu, na którym ten projekt go widział, **nie udało się zainicjować pamięci PSRAM**: radio wypisało błąd przez port szeregowy, nie wysłało ani jednej ramki statusu i zostawiło aplikację bez niczego do sterowania — szczegóły są w poradniku [Alternatywny firmware](/guides/alternative-firmware). Sprawdź więc najpierw, jaką masz płytkę: [Wgrywanie firmware](/guides/installing-firmware) tłumaczy jak, a [instalator](/firmware) odczyta to z układu w kilka sekund.',
      },
      {
        type: 'p',
        text: 'Konfiguracja budowania forka zawiera oba profile pamięci, `esp32s3-ospi` i `esp32s3-qspi`, a README podaje jednolinijkowe wywołanie `arduino-cli compile --profile` dla każdego z nich. Wersja quad jest więc na wyciągnięcie kompilacji — ale tylko kompilacji, bo nikt jej nie opublikował.',
      },
      { type: 'h2', text: 'Co może z tym zrobić instalator na tej stronie' },
      {
        type: 'p',
        text: 'Nie całą robotę. Instalator odczytuje wariant z nazwy katalogu w archiwum wydania, a tutaj archiwum w ogóle nie ma, więc nie ma czego porównać z twoim sprzętem. Zostaje droga surowego `.bin`, która przyjmuje **po jednym pliku naraz** i ustala jego miejsce z nagłówka samego obrazu:',
      },
      {
        type: 'ul',
        items: [
          '`ats-mini.ino.bin` **wczytuje się.** To obraz aplikacji, więc aplikacja proponuje go pod `0x10000` — czyli pod właściwym adresem.',
          '`ats-mini.ino.bootloader.bin` i `ats-mini.ino.partitions.bin` zostają **odrzucone**. Żaden z nich nie jest ani kompletnym obrazem, ani samodzielnym obrazem aplikacji, więc z żadnego nie da się odczytać adresu, a aplikacja go nie zgaduje.',
          'Nie ma **obrazu scalonego**, więc nie ma pojedynczego pliku, który wgrałby całość.',
        ],
      },
      {
        type: 'p',
        text: 'W sumie: instalator potrafi zapisać aplikację forka na radiu, które działa już na oficjalnym firmware, z zaznaczonym obejściem i bez żadnej weryfikacji wariantu. Zakłada to, że bootloader i tablica partycji, które już są w radiu, odpowiadają tym, których oczekuje ta wersja — założenie rozsądne, skoro manifest podaje te same trzy adresy co oficjalny firmware, ale wciąż założenie. Pełna instalacja wszystkich trzech plików wymaga jednej z ręcznych dróg z poradnika [Wgrywanie firmware](/guides/installing-firmware).',
      },
      { type: 'h2', text: 'Zanim to wgrasz' },
      {
        type: 'ul',
        items: [
          '**Najpierw kopia zapasowa**, całkiem poważnie. Nie ma żadnego wydania Monstera, do którego można się wycofać, więc kopia, którą zrobisz teraz, jest jedyną drogą powrotu do firmware’u, który masz — [Kopia zapasowa i odzyskiwanie firmware](/guides/firmware-backup-recovery).',
          '**Potwierdź typ pamięci PSRAM.** Ten plik binarny na płytce, dla której nie powstał, daje radio, które się uruchamia, ale nic nie potrafi — wygląda to alarmująco i da się tego uniknąć w całości.',
          '**Przeczytaj manifest**, żeby wiedzieć, z której oficjalnej wersji zbudowano ten firmware i czego przez to nie dostaniesz.',
        ],
      },
      {
        type: 'p',
        text: 'Jedno uczciwe zastrzeżenie co do tego, co będzie dalej: aplikacja ma pełny profil Monstera, ale powstał on z dokumentacji forka, a nie z działającego radia, i nic z niego nie zostało sprawdzone na takim radiu. [Alternatywny firmware](/guides/alternative-firmware) rozpisuje dokładnie, co jest zadeklarowane, a co sprawdzone.',
      },
    ],
    faqs: [
      {
        q: 'Skąd pobrać firmware ATS Mini Monster?',
        a: 'Nie ma żadnych wydań, więc na stronie wydań nic nie ma. Trzy gotowe obrazy są wrzucone wprost do repozytorium, do katalogu flash/ w gałęzi domyślnej, razem z manifestem podającym adresy zapisu i nazwę wersji. README nie wspomina o tym katalogu.',
      },
      {
        q: 'Czy fork Monster działa na ATS Mini z pamięcią quad PSRAM?',
        a: 'Opublikowany plik binarny jest zbudowany dla pamięci octal. Na jedynym radiu, na którym ten projekt go widział, nie udało się zainicjować pamięci PSRAM: radio wypisało błąd przez port szeregowy i nie wysyłało danych statusu, więc zdalne sterowanie nie działało. Konfiguracja budowania forka zawiera profil quad, więc działającą wersję da się skompilować ze źródeł, ale nikt jej nie opublikował.',
      },
      {
        q: 'Czy mogę wgrać forka Monster instalatorem na tej stronie?',
        a: 'Tylko częściowo. Nie ma archiwum wydania, więc instalator nie ma czego porównać z twoim sprzętem, a jego droga surowego obrazu przyjmuje po jednym pliku naraz. Obraz aplikacji wczytuje się i jest proponowany pod 0x10000; bootloader i tablica partycji zostają odrzucone, bo nie da się z nich odczytać adresu zapisu. Pełna instalacja wszystkich trzech plików wymaga desktopowego narzędzia do wgrywania.',
      },
    ],
  },

  {
    slug: 'installing-berndt-firmware',
    title: 'Wgrywanie firmware H. J. Berndta',
    description:
      'Skąd bierze się ten firmware, co właściwie pobierasz, dlaczego jeden plik binarny obsługuje oba rodzaje pamięci, co przestaje działać w tej aplikacji i jak wrócić do oficjalnego firmware.',
    section: 'firmware',
    devices: ['ats-mini'],
    source: 'reference',
    summary:
      'Osobny projekt, nie fork: co pobierasz, jak się to wgrywa i jaka jest droga powrotu.',
    body: [
      {
        type: 'p',
        text: 'Firmware H. J. Berndta (hjberndt.de) działa na tym samym sprzęcie co oficjalny i poza tym nie ma z nim prawie nic wspólnego. To **osobny projekt, a nie fork**, z własną konsolą, własnym zestawem poleceń i bez jakiejkolwiek ramki statusu — dlatego większość tej aplikacji przy nim milknie. Co przeżywa taką zmianę, opisuje [Alternatywny firmware](/guides/alternative-firmware). Ta strona jest o tym, jak go wgrać i jak się go pozbyć.',
      },
      { type: 'h2', text: 'Co pobierasz' },
      {
        type: 'p',
        text: 'Firmware jest na stronie autora, nie na GitHubie, jako dwa pliki do pobrania: wersja **z** Bluetooth LE i wersja **bez**. Każda z nich to ZIP z jednym plikiem `.bin` i niczym więcej — bez changelogu, bez pliku z wersją, bez osobnych obrazów.',
      },
      {
        type: 'p',
        text: 'Ten jeden plik jest **kompletnym obrazem**: bootloader pod `0x0`, tablica partycji pod `0x8000` i firmware pod `0x10000`, wszystko razem, dokładnie tak jak w scalonym pliku oficjalnego firmware’u. Odczyt jednego z nich to tutaj potwierdził. Wgrywa się go więc jako jeden plik pod `0x0` i nie ma wariantu z trzema plikami. Ponieważ zaczyna się od `0x0`, obejmuje też ten niewielki obszar, w którym oficjalny firmware trzyma ustawienia, więc one tej zmiany nie przeżywają. To przy tym dużo mniejszy plik niż oficjalny obraz scalony — jakieś trzy czwarte megabajta wobec 8 MB — bo nie ma w nim wypełnienia, więc zapis idzie szybko.',
      },
      {
        type: 'p',
        text: 'Jeden plik binarny obsługuje **oba rodzaje pamięci**. Notatki samego autora mówią, że wersja jest świadomie utrzymywana jako pojedynczy plik bez rozróżnienia OSPI/QSPI, i opisują oszczędzanie pamięci po to, żeby tak zostało. Pytanie o wariant, które przy oficjalnym firmware jest najważniejsze, tutaj po prostu nie pada — co znaczy też, że nie ma czego sprawdzać ani czego pomylić.',
      },
      {
        type: 'note',
        text: 'Autor określa swoją stronę jako dziennik prac, a nie instrukcję, i pisze, że firmware wciąż się zmienia. Nie ma numerów wersji do porównania ani not wydania: dostajesz to, co plik zawierał w dniu pobrania. Zachowaj więc ZIP, który wgrałeś, jeśli chcesz mieć możliwość powrotu do niego.',
      },
      { type: 'h2', text: 'Dla jakiego sprzętu powstało' },
      {
        type: 'p',
        text: 'Warto przeczytać, zanim się zdecydujesz. Autor rozwija i testuje na sprzęcie **ATS-Mini V1/V3** z własnymi przeróbkami — drutową zworką dla dekodera RTTY/CW i mikrofonem I2S dla nowszych dekoderów — i wprost pisze, że V4 nigdy nie miał do dyspozycji, więc o tej rewizji niczego nie twierdzi. Firmware celuje w otwarty sprzęt V1 i płytki z nim zgodne.',
      },
      {
        type: 'p',
        text: 'Wersja z Bluetooth ma dodatkowe ostrzeżenie od własnego autora: bardzo mały zapas pamięci bez PSRAM, bufor pierścieniowy na zaledwie 2000 znaków, brak jednoczesnego I2S i uwagę, że prawdopodobnie nie będzie rozwijana — opisuje ją jako doraźne rozwiązanie dla odbiorników z padającymi enkoderami. Zgadza się to z tym, co ten projekt ustalił z drugiej strony: przez całą sesję Bluetooth z tutejszym radiem nie wrócił ani jeden bajt.',
      },
      { type: 'h2', text: 'Wgrywanie' },
      {
        type: 'p',
        text: 'Sam zapis nie ma w sobie nic szczególnego: jeden kompletny obraz pod `0x0`, więc poradzi sobie z nim każde narzędzie z poradnika [Wgrywanie firmware](/guides/installing-firmware), a także [instalator](/firmware) na tej stronie.',
      },
      {
        type: 'ol',
        items: [
          'Rozpakuj ZIP, żeby mieć sam plik `.bin`.',
          'W instalatorze przejdź kroki 1 i 2 normalnie — odczyt układu i tak warto mieć, choć ten firmware nie ma wariantów.',
          'W kroku 4 zaznacz **Mam surowy obraz .bin zamiast archiwum wydania** i wczytaj plik. Aplikacja odczyta jego nagłówek, rozpozna kompletny obraz i zaproponuje `0x0`.',
          'Potwierdź obejście. Luźny `.bin` nie ma oznaczenia wariantu, więc nie ma czego zweryfikować względem twojego sprzętu; tutaj kosztuje to mniej niż zwykle, bo ten firmware nie ma wariantu, który można by pomylić.',
          'W kroku 5 najpierw zrób kopię zapasową, a potem zapisz.',
        ],
      },
      {
        type: 'note',
        text: 'Kopia zapasowa ma tutaj większe znaczenie niż gdziekolwiek indziej na tej stronie. Ten firmware nie ma żadnych wydań, do których można by się wycofać, ani numerów wersji, do których dałoby się wrócić, więc kopia tego, co radio miało wcześniej, jest jedyną pewną drogą powrotu.',
      },
      { type: 'h2', text: 'Większość tej aplikacji milknie' },
      {
        type: 'p',
        text: 'Ten firmware nie wysyła **żadnej ramki statusu**, więc odczyty, które wypełniają panel statusu, dziennik odsłuchów i wskazanie pasma, nie mają czym się wypełnić, a niezgłaszane wartości pokazują **—** zamiast mylącego zera. Aplikacja usuwa też elementy sterowania, których nie potrafi obsłużyć, zamiast je wyszarzać: na radiu potwierdzonym jako Berndt nie ma na stronie panelu pamięci, edytora motywu, kalibracji, uśpienia, skanera widma ani panelu wyszukiwania stacji, razem z ich skrótami klawiaturowymi. Do tego przyjmuje mniej więcej **jedno polecenie na pięć sekund**, więc aplikacja dostosowuje do tego tempo i pokazuje odliczanie.',
      },
      {
        type: 'p',
        text: 'Aplikacja nigdy nie włącza tego profilu sama — pyta, raz na radio, i pamięta twoją odpowiedź dla tego egzemplarza. Dlaczego pyta i co wysyła po twojej zgodzie, opisuje [Alternatywny firmware](/guides/alternative-firmware).',
      },
      { type: 'h2', text: 'Powrót do oficjalnego firmware' },
      {
        type: 'p',
        text: 'Nic w tym firmware nie utrudnia drogi powrotnej. To zwykły zapis do pamięci flash ESP32-S3, tylko w drugą stronę.',
      },
      {
        type: 'ol',
        items: [
          '**Zapisz kopię zapasową, którą zrobiłeś** — kompletny obraz pod `0x0`, dokładnie tak, jak został odczytany. Opisuje to [Kopia zapasowa i odzyskiwanie firmware](/guides/firmware-backup-recovery).',
          '**Albo wgraj oficjalne wydanie od zera** [instalatorem](/firmware) lub jedną z dróg z poradnika [Wgrywanie firmware](/guides/installing-firmware). Tym razem wariant znów ma znaczenie, więc pozwól krokowi 2 odczytać twoją płytkę.',
          '**Wyczyść zapamiętaną odpowiedź aplikacji.** **To nie ten firmware?** w panelu połączenia kasuje potwierdzenie dane dla tego radia, więc przy następnym połączeniu wykrywanie zaczyna się od nowa.',
        ],
      },
      {
        type: 'p',
        text: 'Gdy wrócisz już na oficjalny firmware, poradnik [Wersje firmware](/guides/firmware-versions) opisuje, co właściwie daje jego numer wersji.',
      },
    ],
    faqs: [
      {
        q: 'Skąd wziąć firmware H. J. Berndta do ATS Mini?',
        a: 'Z własnej strony autora pod adresem hjberndt.de, a nie z GitHuba. Są dwa pliki do pobrania, wersja z Bluetooth LE i bez, a każdy z nich to ZIP z jednym plikiem .bin. Strona jest dziennikiem prac, a nie instrukcją, i nie ma tam numerów wersji ani not wydania.',
      },
      {
        q: 'Czy firmware Berndta wymaga wersji OSPI czy QSPI?',
        a: 'Żadnej. Jest tylko jeden plik binarny i obsługuje oba rodzaje pamięci. Autor pisze, że wersja jest świadomie utrzymywana jako pojedynczy plik bez rozróżnienia OSPI/QSPI, więc pytanie o wariant, które dotyczy oficjalnego firmware, tutaj nie pada.',
      },
      {
        q: 'Jak wgrywa się firmware Berndta?',
        a: 'Jako jeden kompletny obraz pod adresem 0x0. Pojedynczy plik .bin w archiwum ZIP zawiera razem bootloader, tablicę partycji i firmware, ułożone tak jak w scalonym pliku oficjalnego firmware, więc nie ma wariantu z trzema plikami. Zapisze go każde narzędzie do ESP32-S3, w tym instalator na tej stronie przez opcję surowego obrazu.',
      },
      {
        q: 'Jak wrócić do oficjalnego firmware po wgraniu firmware Berndta?',
        a: 'Zapisz kopię zapasową zrobioną przed wgraniem, pod 0x0, albo wgraj oficjalne wydanie od zera — co znaczy, że znów trzeba wybrać właściwą wersję OSPI albo QSPI dla swojej płytki. Potem wyczyść zapamiętaną przez aplikację odpowiedź przyciskiem „To nie ten firmware?” w panelu połączenia, żeby przy następnym połączeniu wykryła firmware od nowa.',
      },
    ],
  },

  {
    slug: 'best-antenna-for-ats-mini',
    title: 'Najlepsza antena do ATS Mini',
    description:
      'Jaką antenę kupić do ATS Mini, zależnie od sytuacji: słuchanie w mieszkaniu, podróże, DX z balkonu czy longwire w ogrodzie — z wyborem z katalogu akcesoriów i jednym ulepszeniem, które kosztuje prawie nic.',
    section: 'buying',
    devices: ['ats-mini'],
    source: 'buying',
    summary:
      'Właściwa antena do twojej sytuacji — w domu, w podróży, na balkonie czy w ogrodzie — i dlaczego przeciwwaga bije większość z nich w przeliczeniu na złotówkę.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005012053026120',
        blurb:
          'Najtańsza pozycja na tej stronie i ta, którą warto dołożyć niezależnie od reszty — przypinany przewód uziemiający podnosi sygnał i SNR na falach krótkich bardziej niż dłuższy pręt.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005007841833372',
        blurb:
          'Wybór do mieszkania: pętla pasywna jest cicha i kierunkowa, więc możesz obrócić ją tak, by wyciszyć szum ładowarek i routera.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005006546131583',
        blurb:
          'Wybór na zewnątrz: długi drut zasilany z końca przez transformator 9:1 to klasyczny tani skok jakości na falach krótkich.',
      },
      {
        gearSlug: 'antennas',
        productId: '32808085878',
        blurb:
          'Wybór w teren — zwijany drut, który pakuje się na płasko i wpina krokodylkiem w rozłożoną antenę teleskopową.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Fabryczna antena teleskopowa jest naprawdę w porządku na FM i do silnej lokalnej stacji AM. Na falach krótkich walczy z fizyką: ćwierć długości fali przy 6 MHz to około dwunastu metrów, więc 60-centymetrowy pręt jest maleńkim pojemnościowym „kikutem”. Dobra wiadomość: ATS Mini jest zaprojektowane dokładnie pod to — jego wejście antenowe jest celowo **wysokoimpedancyjne**, dostrojone do krótkiego pręta, a nie do 50-omowego kabla koncentrycznego — a najlepsze ulepszenia są tanie. Ta strona dobiera antenę do twojej sytuacji; każdą propozycję opisujemy szczegółowo, z linkami do ofert, w [katalogu anten](/gear/antennas).',
      },
      { type: 'h2', text: 'Krótka odpowiedź, według sytuacji' },
      {
        type: 'table',
        columns: ['Twoja sytuacja', 'Najlepszy wybór', 'Dlaczego'],
        rows: [
          [
            'Mieszkanie albo słuchanie w domu, fale średnie + krótkie, dookoła zakłócenia elektryczne',
            '[Pasywna pętla YouLoop](/gear/antennas) + przewód przeciwwagi',
            'Pasywna pętla jest cicha i kierunkowa: obróć ją, by wyciąć szum ładowarek i routerów. Nie przesteruje radia i nie potrzebuje zasilania.',
          ],
          [
            'Podróże — zestaw kieszonkowy, słuchanie w parku lub hotelu',
            '[Antena zwijana na szpulce](/gear/antennas) przypięta do pręta + przeciwwaga',
            'Zwijany przewód pakuje się na płasko i przypina krokodylkiem do rozłożonego pręta. Używaj krokodylka, nie wtyczki 3,5 mm — to gniazdo w radiu to wyjście audio.',
          ],
          [
            'Poważny DX na falach krótkich za małe pieniądze, z ogrodem lub podwórkiem',
            '[Transformator 9:1 + longwire](/gear/antennas)',
            'Przypadkowy przewód zasilany z końca przez transformator dopasowujący 9:1 to klasyczne tanie ulepszenie zewnętrzne — cichsze i mocniejsze niż jakikolwiek pręt. Nie przesadzaj z długością; długie przewody przesterowują to radio.',
          ],
          [
            'Balkon albo dach, brak miejsca na przewód',
            '[Aktywna pętla MLA-30+](/gear/antennas)',
            'Aktywna pętla odbiorcza tnie miejski szum elektryczny tak, jak potrafią to pętle, i mieści się na barierce. Potrzebuje zasilania USB przez bias-tee i naprawdę chce wisieć na zewnątrz.',
          ],
          [
            'Bardzo mało miejsca, fale długie/średnie/krótkie, ciche otoczenie',
            '[Aktywna antena Mini Whip](/gear/antennas)',
            'Klasyczna sonda pola elektrycznego gra znacznie powyżej swoich rozmiarów, ale wzmacnia też lokalny szum — najlepiej czuje się z dala od domowej elektroniki, z zasilaniem podawanym kablem.',
          ],
          [
            'Głównie lepsze FM (i silne fale średnie)',
            '[Dłuższa antena teleskopowa](/gear/antennas)',
            'W okolicy 100 MHz dłuższy pręt zbliża się do rezonansowej ćwierćfali, więc dodatkowa długość naprawdę popłaca na FM. Na falach krótkich pomaga znacznie mniej niż przeciwwaga.',
          ],
          [
            'CB (27 MHz) i górne pasma krótkofalowe, na zewnątrz',
            '[Antena CB 27 MHz](/gear/antennas)',
            'Rezonansowy element na 11 metrów, nie antena szerokopasmowa — ale jako większy zewnętrzny pręt słyszy górne pasma KF lepiej niż fabryczny.',
          ],
          [
            'Wydać jak najmniej',
            '[Przeciwwaga / przewód masy](/gear/antennas)',
            'Kilka metrów przewodu z krokodylkiem do masy radia podnosi sygnał i SNR na falach krótkich bardziej niż dodatkowa długość pręta — ulepszenie o najwyższej wartości na tej stronie.',
          ],
        ],
      },
      { type: 'h2', text: 'Jak wybrać: trzy pytania' },
      {
        type: 'ol',
        items: [
          '**Gdzie słuchasz?** W domu ogranicza cię zwykle lokalny szum elektryczny — nie siła sygnału — i wygrywają ciche, kierunkowe anteny (pętle). Na zewnątrz wygrywa sama powierzchnia zbierania, a przewód bije wszystko w przeliczeniu na złotówkę.',
          '**Które pasma?** FM nagradza dłuższy pręt. Fale średnie i dolne pasma KF nagradzają pętlę albo odniesienie do masy. Całe fale krótkie nagradzają przewód na zewnątrz albo antenę aktywną.',
          '**Ile miejsca i wysiłku?** Przeciwwaga to zero wysiłku. Pętla wisi na karniszu. Longwire potrzebuje miejsca do rozwieszenia i chwili zabezpieczenia przed pogodą.',
        ],
      },
      { type: 'h2', text: 'Pręt vs przewód vs pętla vs antena aktywna' },
      {
        type: 'p',
        text: '**Pręt** jest wygodny i samowystarczalny; na FM potrafi być naprawdę dobry, na falach krótkich zawsze jest kompromisem. **Przewód** ma najwięcej powierzchni zbierania za te pieniądze, a na zewnątrz i z dala od domu — najniższy szum; przez transformator 9:1 to klasyczny krok wyżej. **Pasywna pętla** wymienia surowy sygnał na ciszę i kierunkowość, czyli dokładnie tę zamianę, której chcesz w domu. **Antena aktywna** (Mini Whip, aktywny pręt, MLA-30+) dodaje wzmacniacz za małym elementem: więcej sygnału z ciasnego miejsca, ale i większe ryzyko — wszystkie potrzebują zasilania DC podawanego kablem i wszystkie potrafią przesterować skromny front-end układu SI4732 i rozrzucić „duchy” sygnałów po pasmach. Gdy to się zdarzy, po pierwsze sięgnij po [tłumik i AGC](/guides/gain-agc-attenuator) samego radia.',
      },
      { type: 'h2', text: 'Przeciwwaga: ulepszenie prawie za darmo' },
      {
        type: 'p',
        text: 'Pręt pracuje względem odniesienia do masy, a w radiu kieszonkowym tym odniesieniem jest zwykle **twoja dłoń i ciało**. Dlatego radio często brzmi gorzej w podstawce niż trzymane w ręce. Przypnij kilka metrów zwykłego izolowanego przewodu do masy radia i pozwól mu leżeć na podłodze: sygnał i SNR na dolnych pasmach rosną bardziej, niż da jakakolwiek dodatkowa długość pręta. Masą jest zewnętrzna metalowa część gniazda SMA, w które wkręca się pręt, albo radełkowana nakrętka u jego podstawy; przewód z krokodylkami trzyma się tam dobrze. Nie do samego pręta: przewód na pręcie wydłuża antenę, a to inna sztuczka. Drugi koniec zostaw luzem, niepodłączony do niczego. Jakąkolwiek antenę główną wybierzesz z tabeli, dodaj też przeciwwagę.',
      },
      { type: 'h2', text: 'Uważaj na złącze' },
      {
        type: 'p',
        text: 'Gniazdo radia to **SMA żeńskie**, więc wszystko, co się wkręca, musi kończyć się wtykiem **SMA męskim** — tym z małym środkowym pinem. Uważaj na RP-SMA, które wygląda identycznie, ale ma pin i gniazdo zamienione miejscami i się nie skręci. Anteny zakończone BNC, PL-259 albo wtykiem TV potrzebują jednej przejściówki; [poradnik przejściówek](/gear/adapters) opisuje którą wybrać i jak uniknąć klasycznych pomyłek.',
      },
      {
        type: 'note',
        text: 'Odłączaj antenę zewnętrzną w czasie burzy i gdy nie słuchasz. Wyładowanie statyczne przez gniazdo potrafi po cichu ogłuszyć front-end przenośnego odbiornika. Aby sprawdzić, co nowa antena naprawdę daje, obserwuj RSSI, a zwłaszcza SNR w [panelu statusu](/guides/reading-the-status-panel), albo przeskanuj pasmo [skanerem widma](/guides/spectrum-scanner) przed i po.',
      },
    ],
    faqs: [
      {
        q: 'Jaka jest ogólnie najlepsza antena do ATS Mini?',
        a: 'Nie ma jednej najlepszej — zależy, gdzie słuchasz. W domu, w zaszumionym bloku, najmocniejszym zestawem jest pasywna pętla typu YouLoop plus przewód przeciwwagi. Z miejscem na zewnątrz longwire zasilany z końca przez transformator 9:1 bije wszystko w przeliczeniu na cenę. Jeśli chcesz tylko lepszego FM, wystarczy dłuższa antena teleskopowa.',
      },
      {
        q: 'Czy potrzebuję anteny ze wzmacniaczem (aktywnej)?',
        a: 'Tylko jeśli brak miejsca wyklucza przewód i pętlę. Anteny aktywne, jak Mini Whip czy MLA-30+, wyciągają silny sygnał z małego elementu, ale potrzebują zasilania DC podawanego kablem i potrafią przesterować front-end ATS Mini, tworząc „duchy” sygnałów. Najpierw wypróbuj przeciwwagę i pasywną pętlę; są tańsze i niczego nie przesterują.',
      },
      {
        q: 'Czy mogę podłączyć antenę do gniazda 3,5 mm?',
        a: 'Nie. Gniazdo 3,5 mm w ATS Mini to wyjście słuchawkowe (audio), nie wejście antenowe. Anteny zewnętrzne podłącza się do gniazda SMA, a anteny przewodowe, jak zwijana na szpulce, przypina się krokodylkiem do pręta.',
      },
      {
        q: 'Dlaczego radio brzmi lepiej w mojej ręce niż w podstawce?',
        a: 'Pręt używa twojego ciała jako odniesienia do masy, więc trzymanie radia w praktyce powiększa antenę. Przewód przeciwwagi przypięty do masy radia przywraca (i zwykle przebija) ten efekt, gdy radio stoi w podstawce.',
      },
      {
        q: 'Jakiego złącza używa gniazdo antenowe ATS Mini?',
        a: 'Gniazda SMA żeńskiego, więc antena lub przejściówka musi kończyć się wtykiem SMA męskim — tym z małym środkowym pinem. RP-SMA wygląda tak samo, ale ma pin i gniazdo zamienione i się nie skręci.',
      },
    ],
  },

  {
    slug: 'ats-mini-starter-kit',
    title: 'Zestaw startowy ATS Mini: wszystko, czego potrzebujesz',
    description:
      'Kompletny zestaw startowy ATS Mini, element po elemencie: radio, kabel USB-C z transmisją danych, antena i przeciwwaga, słuchawki — do czego służy każda część, ile to z grubsza kosztuje i co może poczekać.',
    section: 'buying',
    devices: ['ats-mini'],
    source: 'buying',
    summary:
      'Radio plus cztery tanie rzeczy tworzą kompletny zestaw — do czego służy każda z nich, przybliżona suma i które dodatki mogą poczekać.',
    gear: [
      {
        gearSlug: 'ats-mini-radio',
        productId: '1005010439215966',
        blurb:
          'Pozycja pierwsza: aktualna rewizja i wersja, którą sprzedaje większość ofert. Dekodowanie CW/RTTY w radiu działa bez lutowania.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005008686189196',
        blurb:
          'Pozycja druga, ta najczęściej pomijana: sprawdzony kabel z liniami danych. Kabel tylko do ładowania to najczęstszy powód, dla którego aplikacja nie widzi radia.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005012053026120',
        blurb:
          'Kilka metrów przypinanego drutu — najtańsza rzecz w zestawie i w przeliczeniu na złotówkę najskuteczniejsza.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005006995780652',
        blurb:
          'Słuchawki, w których słychać sygnał w szumie, napędzane prawdziwym wzmacniaczem słuchawkowym za gniazdem 3,5 mm.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'ATS Mini potrzebuje zaskakująco niewiele dookoła. Radio, jeden właściwy kabel, drobne ulepszenie anteny i porządne słuchawki tworzą kompletną stację nasłuchową fal krótkich, która mieści się w kieszeni kurtki. Ta strona to lista kontrolna; każdy element pochodzi z ręcznie wybranego [katalogu akcesoriów](/gear), gdzie ma własny opis i link do oferty.',
      },
      { type: 'h2', text: 'Niezbędny zestaw' },
      {
        type: 'dl',
        items: [
          {
            term: '1. Radio',
            desc: 'Kup aktualną rewizję **V4** albo starszą **V3S**, by zaoszczędzić — obie działają na tym samym firmware i identycznie z tą aplikacją. Unikaj zwykłego V3 (wczesne płytki rozładowują baterię po wyłączeniu), a każdą ofertę „V5” traktuj jako podróbkę. Szczegóły w [wersjach odbiornika](/gear/ats-mini-radio) i [porównaniu wersji](/guides/ats-mini-versions-compared).',
          },
          {
            term: '2. Kabel USB-C z transmisją danych',
            desc: 'Najczęstsza pułapka. Radio ładuje się, wgrywa firmware i obsługuje zdalne sterowanie USB tej strony przez jedno gniazdo USB-C, a wiele dołączanych lub tanich kabli przenosi **tylko zasilanie**. Sprawdzony krótki [kabel danych](/gear/accessories) eliminuje zgadywanie. Jeśli aplikacja nie chce się połączyć, podejrzewaj kabel, zanim radio.',
          },
          {
            term: '3. Antena lepsza niż fabryczny pręt',
            desc: 'Dołączony pręt dobrze pokrywa FM; fale krótkie chcą więcej. Zacznij od dłuższej [anteny teleskopowej](/gear/antennas) albo przypinanej [anteny zwijanej](/gear/antennas) w teren. [Poradnik antenowy](/guides/best-antenna-for-ats-mini) dobiera wybór do twojej sytuacji.',
          },
          {
            term: '4. Przewód przeciwwagi',
            desc: 'Kilka metrów [przewodu masy](/gear/antennas) z krokodylkiem — najtańszy element zestawu i, w przeliczeniu na złotówkę, najskuteczniejszy. Przypięty do masy radia, czyli zewnętrznej metalowej części gniazda antenowego, podnosi sygnał i SNR na falach krótkich bardziej niż dodatkowa długość pręta.',
          },
          {
            term: '5. Słuchawki',
            desc: 'Fale krótkie i SSB żyją nisko w szumie, a wbudowany głośnik ma swoje granice. Tani, strojony zestaw jak [KZ Castor](/gear/accessories) wpina się w wyjście 3,5 mm radia i pozwala słyszeć w głąb szumu, a nie obok niego.',
          },
        ],
      },
      { type: 'h2', text: 'Ile z grubsza kosztuje zestaw' },
      {
        type: 'p',
        text: 'Ceny na AliExpress się zmieniają, więc traktuj te liczby jako orientacyjne, nie jako cennik — [strony akcesoriów](/gear) pokazują aktualne ceny każdej pozycji. W dużym przybliżeniu: radio to główny koszt (V3S zwykle taniej niż V4), kabel, pręt i przeciwwaga to po kilka dolarów, a słuchawki plasują się pośrodku.',
      },
      {
        type: 'table',
        columns: ['Element', 'Przybliżona cena'],
        rows: [
          ['Odbiornik ATS Mini (V3S lub V4)', '30–55 USD'],
          ['Krótki kabel USB-C z transmisją danych', '2–5 USD'],
          ['Antena teleskopowa lub zwijana', '3–10 USD'],
          ['Przeciwwaga / przewód masy', '2–5 USD'],
          ['Słuchawki KZ Castor', '15–20 USD'],
        ],
      },
      {
        type: 'p',
        text: 'Razem: **wszystko za około 55–95 USD**, z czego samo radio to znacznie ponad połowa. Pomijając słuchawki i używając przewodu, który już masz, zamkniesz działający zestaw poniżej 50 USD.',
      },
      { type: 'h2', text: 'Warto dodać później' },
      {
        type: 'ul',
        items: [
          '[Podstawkę z druku 3D](/gear/accessories), która ustawia radio pod czytelnym kątem — sprawdź, czy pasuje do twojej rewizji obudowy.',
          '[Pasywną pętlę YouLoop](/gear/antennas), jeśli słuchasz w domu w zaszumionym budynku.',
          '[Przejściówkę SMA](/gear/adapters) dopiero wtedy, gdy masz konkretną antenę do podłączenia — gniazdo jest SMA żeńskie, więc końcówka przejściówki musi być SMA męska.',
          'Etui lub mały twardy futerał oraz folię ochronną przyciętą do 1,9-calowego wyświetlacza.',
        ],
      },
      { type: 'h2', text: 'Pierwsza godzina z zestawem' },
      {
        type: 'ol',
        items: [
          'Naładuj radio i zaktualizuj firmware do **2.34 lub nowszego** kablem danych — to odblokowuje sterowanie Bluetooth i szybkie strojenie. Zobacz [wersje firmware](/guides/firmware-versions).',
          'W radiu ustaw **USB Port → Ad hoc** (albo Bluetooth → Ad hoc), a potem [połącz je z tą aplikacją](/guides/connecting-usb-bluetooth).',
          'Przypnij przeciwwagę, rozłóż pręt i pozwól, by [seek](/guides/seek-stations) albo [przeglądarka rozkładów EiBi](/guides/eibi-schedule-browser) znalazły ci coś do słuchania.',
        ],
      },
      {
        type: 'note',
        text: 'Wszystko tutaj jest wybrane ręcznie i wskazane co do konkretnego produktu w [katalogu akcesoriów](/gear); część linków tam to linki afiliacyjne, co nigdy nie zmienia ceny, którą płacisz.',
      },
    ],
    faqs: [
      {
        q: 'Czego potrzebuję na start z ATS Mini?',
        a: 'Pięciu rzeczy: samego radia (V4, a przy mniejszym budżecie V3S), kabla USB-C z transmisją danych, anteny lepszej niż fabryczny pręt, przewodu przeciwwagi i słuchawek. Razem to około 55–95 USD, z czego większość stanowi radio.',
      },
      {
        q: 'Po co mi specjalny kabel USB-C?',
        a: 'Kabel nie jest specjalny — musi po prostu przenosić dane, a wiele tanich kabli USB-C przenosi tylko zasilanie. ATS Mini wgrywa firmware i rozmawia z tą aplikacją przez to gniazdo, więc kabel tylko do ładowania to najczęstszy powód, dla którego radio „nie chce się połączyć”.',
      },
      {
        q: 'Czy fabryczna antena wystarczy?',
        a: 'Do FM i silnych stacji na falach średnich — tak. Na falach krótkich przewód przeciwwagi plus dłuższy pręt albo antena zwijana dają natychmiastową, słyszalną różnicę za kilka dolarów.',
      },
      {
        q: 'Czy potrzebuję słuchawek, czy głośnik wystarczy?',
        a: 'Wbudowany głośnik wystarcza do silnych nadawców. Przy słabych sygnałach fal krótkich i SSB słuchawki pozwalają usłyszeć detale, które mały głośnik zagłusza — a radio ma za gniazdem 3,5 mm prawdziwy wzmacniacz słuchawkowy, który je napędzi.',
      },
      {
        q: 'Ile kosztuje kompletny zestaw ATS Mini?',
        a: 'Około 55–95 USD za radio, kabel, antenę, przeciwwagę i słuchawki, zależnie od wersji radia i sprzedawcy. Ceny się zmieniają, więc aktualne kwoty sprawdzaj na stronach akcesoriów, zamiast polegać na jednej stałej liczbie.',
      },
    ],
  },

  {
    slug: 'ats-mini-versions-compared',
    title: 'ATS Mini V3 vs V4 vs V4b: porównanie. Czy istnieje V5?',
    description:
      'Porównanie AMNVOLT ATS Mini V3, V3S, V4 i V4b: co się zmieniło, co pozostało identyczne, którą wersję kupić i dlaczego oferta „V5” to sygnał ostrzegawczy.',
    section: 'buying',
    devices: ['ats-mini'],
    source: 'buying',
    summary:
      'Co naprawdę zmieniło się między rewizjami sprzętu, co pozostało identyczne i którą kupić dzisiaj.',
    gear: [
      {
        gearSlug: 'ats-mini-radio',
        productId: '1005010439215966',
        blurb:
          'Rewizja polecana w tym porównaniu, gdy zaczynasz od zera: solidniejsza obudowa i fabryczne okablowanie dekodera.',
      },
      {
        gearSlug: 'ats-mini-radio',
        productId: '1005010779433985',
        blurb:
          'Tańsza droga — ten sam odbiór i to samo oprogramowanie za mniej. Sprawdź, czy oferta to V3S, a nie wczesne zwykłe V3.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'ATS Mini przeszło kilka rewizji płytki — V1, V2, V3, V3S, potem V4 (z wariantami płytek V4a i V4b, z których ten drugi jest sprzedawany otwarcie jako „V4B”). Numery wersji sugerują większe różnice, niż istnieją: odbiornik, procesor i wyświetlacz są takie same w każdej rewizji i wszystkie działają na tym samym otwartym [firmware](/guides/firmware-versions). Zmieniały się stopień wejściowy anteny, błąd baterii, obudowa i okablowanie do dekodowania na urządzeniu. Oto uczciwe porównanie.',
      },
      { type: 'h2', text: 'Tabela porównawcza' },
      {
        type: 'table',
        columns: ['', 'V3', 'V3S', 'V4', 'V4b'],
        rows: [
          ['Układ odbiorczy', 'SI4732', 'SI4732', 'SI4732', 'SI4732'],
          ['Procesor', 'ESP32-S3', 'ESP32-S3', 'ESP32-S3', 'ESP32-S3'],
          ['Wyświetlacz', '1,9″ kolorowy (identyczny)', 'Ten sam', 'Ten sam', 'Ten sam'],
          ['Pokrycie', '150 kHz–30 MHz + FM 64–108 MHz', 'To samo', 'To samo', 'To samo'],
          ['Wysokoimpedancyjne wejście (JFET)', 'Tak — wprowadzone tutaj', 'Tak', 'Tak', 'Tak'],
          [
            'Rozładowywanie baterii po wyłączeniu',
            '**Dotknięte** — stopień JFET zasilany z nieregulowanej szyny baterii',
            'Naprawione (przeniesiony na szynę regulowaną)',
            'Nie dotyczy',
            'Nie dotyczy',
          ],
          [
            'Dekodowanie CW/RTTY bez lutowania',
            'Nie — wymaga przeróbki jednym przewodem',
            'Nie — wymaga przeróbki jednym przewodem',
            'Tylko z płytką V4a/V4b w środku',
            'Tak — fabryczne doprowadzenie audio do ESP32',
          ],
          [
            'Obudowa',
            'Plastikowa, z oznaczeniem AMNVOLT',
            'Plastikowa, z oznaczeniem AMNVOLT',
            'Solidniejsza plastikowa obudowa',
            'Solidniejsza plastikowa obudowa',
          ],
          ['Gniazdo antenowe', 'SMA żeńskie', 'SMA żeńskie', 'SMA żeńskie', 'SMA żeńskie'],
          ['Bateria', 'Wbudowana, ładowana przez USB-C', 'Ta sama', 'Ta sama', 'Ta sama'],
          ['Działa na aktualnym firmware (2.34+)', 'Tak', 'Tak', 'Tak', 'Tak'],
          ['Działa z tą aplikacją', 'Tak', 'Tak', 'Tak', 'Tak'],
          [
            'Nadal w sprzedaży',
            'Zastąpione — kup zamiast tego V3S',
            'Tak (wybór budżetowy)',
            'Tak',
            'Tak (aktualna najwyższa rewizja)',
          ],
        ],
      },
      {
        type: 'note',
        text: 'Pojemność baterii jest reklamowana jako około 800 mAh w nowszych rewizjach, ale nie weryfikowaliśmy jej dla każdej wersji, więc tabela nie twierdzi, że rewizje się tu różnią. Dokładne różnice między wewnętrznymi płytkami V4a i V4b, poza fabrycznym okablowaniem do dekodowania, również nie są oficjalnie udokumentowane.',
      },
      { type: 'h2', text: 'Co naprawdę zmieniła każda rewizja' },
      {
        type: 'p',
        text: '**V3** dodało wysokoimpedancyjny stopień wejściowy JFET, dzięki któremu krótki pręt działa tak dobrze, jak działa — i wyszło z prawdziwą wadą: stopień był zasilany z nieregulowanej baterii, więc wczesne płytki V3 pobierają kilka miliamperów nawet przy wyłączonym radiu. **V3S** to poprawiona płytka i powód, dla którego „kupuj V3S, nie zwykłe V3” to standardowa rada. **V4** przyniosło solidniejszą obudowę i poprawki audio. Płytki **V4a/V4b** dodają jeszcze jedno: wyjście audio SI4732 jest fabrycznie doprowadzone do ESP32, więc radio samo dekoduje CW i RTTY — to funkcja firmware, którą starsze płytki też mogą uruchomić po przeróbce jednym przewodem. Żaden z tych kroków nie zmienił tego, jak dobrze radio słyszy; charakter front-endu i wyświetlacz są te same w całej linii.',
      },
      { type: 'h2', text: 'Którą wersję kupić?' },
      {
        type: 'ul',
        items: [
          '**Zaczynasz od zera:** **V4** (płytka V4b) — aktualna rewizja, bez lutowania przy funkcjach dekodowania i wersja, którą sprzedaje większość ofert. Sprawdzone oferty znajdziesz na [stronie odbiornika](/gear/ats-mini-radio).',
          '**Przy mniejszym budżecie:** **V3S** — ten sam odbiór i ten sam firmware za mniejsze pieniądze. Rezygnujesz z fabrycznego okablowania do dekodowania i nowszej obudowy, z niczego więcej, co ma znaczenie.',
          '**Unikaj:** zwykłego **V3** (rozładowywanie baterii), wszystkiego sprzedawanego jako **„V5”** (twórcy mówią, że V4 jest ostateczne, więc oferty V5 to podróbki) oraz nieoznaczonych metalowych obudów — podrabiający podobno wkładają płytki klasy V1 do metalowych skorup.',
        ],
      },
      { type: 'h2', text: 'Firmware: wielki wyrównywacz' },
      {
        type: 'p',
        text: 'Każda z tych rewizji działa na tym samym otwartym firmware i to znaczy więcej niż różnice płytek. Sterowanie Bluetooth, szybkie bezpośrednie strojenie i zdalne sterowanie USB tej strony pojawiły się w **firmware 2.34**, a V3S z wgranym aktualnym wydaniem ma je wszystkie. Funkcji, które naprawdę wymagają nowszego sprzętu, jest niewiele — w zasadzie tylko ścieżka dekodowania CW/RTTY bez lutowania. Szczegóły w [wersjach firmware](/guides/firmware-versions), a notatki zakupowe w [poradniku odbiornika](/gear/ats-mini-radio). Gdy któreś z nich stanie na twoim biurku, [połącz je z tą aplikacją](/guides/connecting-usb-bluetooth) — doświadczenie jest identyczne.',
      },
    ],
    faqs: [
      {
        q: 'Czym różni się ATS Mini V3S od V4?',
        a: 'Odbiór jest ten sam — oba używają odbiornika SI4732, procesora ESP32-S3 i identycznego 1,9-calowego wyświetlacza. V4 ma solidniejszą obudowę, a z płytką V4a/V4b fabryczne okablowanie, dzięki któremu radio dekoduje CW i RTTY bez lutowania. V3S to poprawiona płytka V3 i typowy wybór budżetowy.',
      },
      {
        q: 'Czy unikać zwykłego V3?',
        a: 'Tak, wybierz V3S. Wczesne płytki V3 zasilały stopień wejściowy JFET z nieregulowanej szyny baterii, więc pobierają kilka miliamperów nawet po wyłączeniu. W V3S przeniesiono go na szynę regulowaną i usunięto ten pobór.',
      },
      {
        q: 'Czy istnieje ATS Mini V5?',
        a: 'Nie. Twórcy uważają konstrukcję V4 za kompletną i zapowiedzieli, że nie planują V5 w krótkim terminie, więc każdą ofertę sprzedającą „V5” należy traktować jako podróbkę.',
      },
      {
        q: 'Czy ATS Mini V4 odbiera DAB?',
        a: 'Nie. Każda rewizja ma układ SI4732, który obsługuje FM, AM, fale długie, krótkie i SSB, ale nie DAB. Do DAB potrzebny jest inny odbiornik, na przykład RTL-SDR, z którym ta aplikacja też współpracuje.',
      },
      {
        q: 'Czy V4 ma lepszy wyświetlacz albo lepszy odbiór?',
        a: 'Nie. Kolorowy wyświetlacz 1,9 cala jest identyczny w każdej rewizji, a podstawowy odbiór na SI4732 ten sam. Oferty sprzedające nowszą wersję „lepszym wyświetlaczem” to marketing; prawdziwe różnice to obudowa, detale audio i okablowanie do dekodowania.',
      },
      {
        q: 'Czy wszystkie wersje działają na najnowszym firmware i z tą aplikacją?',
        a: 'Tak. V3, V3S, V4 i V4b działają na tym samym otwartym firmware. Wgraj 2.34 lub nowszy, a każda wersja dostaje sterowanie Bluetooth, szybkie strojenie i zdalne sterowanie USB, z którego korzysta ta aplikacja.',
      },
      {
        q: 'Jak rozpoznać podróbkę ATS Mini?',
        a: 'Oryginalne urządzenia w plastikowej obudowie mają na niej nazwę AMNVOLT. Uważaj na nieoznaczone jednostki w metalowych obudowach (podróbki podobno ukrywają płytki klasy V1 w metalowych skorupach) i na każdą ofertę „V5”, która jako prawdziwy produkt nie istnieje.',
      },
    ],
  },

  ...RTL_SDR_ARTICLES,
];

export function getArticle(slug) {
  return GUIDE_ARTICLES.find((a) => a.slug === slug) || null;
}

// Fail the build if an article's `gear` references an unknown gear-page slug
// or a productId missing from that gear entry. RecommendedGear silently skips
// unresolvable references, so a typo (especially in a 13-digit id) would
// otherwise vanish without a trace — and the card's deep link (#product-<id>)
// would point at an anchor that does not exist. This surfaces it in
// `yarn build` instead (same pattern as the products-block check in gear.js).
for (const article of GUIDE_ARTICLES) {
  for (const { gearSlug, productId } of article.gear ?? []) {
    const entry = GEAR_ITEMS.find((g) => g.slug === gearSlug);
    if (!entry) {
      throw new Error(
        `guide.js: article "${article.slug}" references unknown gear slug "${gearSlug}"`
      );
    }
    if (!entry.products.some((p) => p.productId === productId)) {
      throw new Error(
        `guide.js: article "${article.slug}" references unknown productId "${productId}" in gear entry "${gearSlug}"`
      );
    }
  }
}

// Every article says which receiver it is for (`devices`, see
// src/content/devices.js): the hub's device filter and the tags read it.
for (const article of GUIDE_ARTICLES) {
  if (!isValidDeviceList(article.devices)) {
    throw new Error(`guide.js: article "${article.slug}" needs a valid devices list`);
  }
}
