// Hand-curated gear catalogue for the /gear pages.
//
// IMPORTANT: products are ALWAYS chosen by hand, by exact AliExpress
// `productId` (the number in an item URL: aliexpress.com/item/<productId>.html).
// Never populate this from keyword search: its relevance for niche terms is poor.
// The cron sync (src/functions/aliexpressSync.js) reads this list, fetches live
// price/image/affiliate-link per productId, and writes a snapshot to KV that the
// /gear pages read; the editorial `label`/`description`/`note` below stay static.
//
// Item (page) shape:
//   { slug, title, description, category, note?, products: [...] }
// Product shape:
//   { productId, sourceUrl, label, description }
// `sourceUrl` is the canonical item URL passed to link.generate.

import { isValidDeviceList } from '../devices.js';

export const GEAR_CATEGORIES = {
  radio: 'Odbiornik',
  antenna: 'Antena',
  adapter: 'Adapter / złącze',
  accessory: 'Akcesorium',
};

const item = (id) => `https://www.aliexpress.com/item/${id}.html`;

/** @type {Array<{slug:string,title:string,description:string,category:keyof typeof GEAR_CATEGORIES,note?:string,body:Array<object>,products:Array<{productId:string,sourceUrl:string,label:string,description:string}>}>} */
// Each entry also carries an editorial `body: [...]` (guide-style blocks; see
// src/content/guide.js for block types) rendered by GearBody on /gear/<slug>.
// A `{ type:'products', ids:[productId,...] }` block places ProductCards; the ids
// must exist in that entry's `products` array. Prices/images/links come from the
// KV snapshot at render time — the body text stays static.
export const GEAR_ITEMS = [
  {
    slug: 'ats-mini-radio',
    title: 'ATS Mini V4, V4b czy V3S: które kupić',
    description:
      'Czym różnią się rewizje AMNVOLT ATS Mini (V3, V3S, V4 i V4b), którą kupić i co sprawdzić, żeby dostać oryginalny egzemplarz z możliwością wgrania firmware.',
    category: 'radio',
    body: [
      {
        type: 'p',
        text: 'ATS Mini to właściwie nie tyle produkt, co projekt firmware — esp32-si4732/ats-mini na GitHubie — który — tak się złożyło — trafia do sprzedaży w małej, porządnie wykonanej obudowie pod marką AMNVOLT. Sprzętowo to odbiornik DSP Silicon Labs SI4732 w parze z ESP32-S3, pokrywający FM, MW, LW i fale krótkie plus SSB. To, że firmware jest otwarty i można go wgrywać, to jedyny powód, dla którego ta strona w ogóle może sterować radiem przez USB lub Bluetooth.',
      },
      { type: 'h2', text: 'Historia wersji, bez marketingu' },
      {
        type: 'p',
        text: 'Linia obejmuje V1, V2, V3, V3S, a potem V4 (z wewnętrznymi płytkami V4a i V4b). V1 nie jest już produkowana; obecnie sprzedaje się V4 oraz starszą V3S. Każdy krok zmieniał coś realnego: V3 dodała wysokoimpedancyjny stopień wejściowy na tranzystorze JFET, V3S naprawiła w nim błąd związany z baterią, a V4 przyniosła solidniejszą obudowę oraz drobną zmianę w okablowaniu, dzięki której radio samodzielnie dekoduje CW i RTTY. Różnice w jednym miejscu pokazuje [tabela porównawcza wersji](/guides/ats-mini-versions-compared).',
      },
      {
        type: 'p',
        text: 'Warto też wiedzieć, co się nie zmieniło. Kolorowy ekran 1.9 cala jest identyczny w każdej rewizji, tak samo jak sam tor odbiorczy SI4732. Większość numerów wersji dotyczy wzmacniacza słuchawkowego, obudowy i dekodowania, a nie tego, ile stacji usłyszysz. Jeśli aukcja reklamuje nowszą płytkę „lepszym wyświetlaczem”, to marketing; panel jest dokładnie ten sam.',
      },
      {
        type: 'note',
        text: 'Jeśli kupujesz „v3”, wybierz konkretnie V3S. Wczesne zwykłe płytki V3 miały stopień wejściowy JFET podłączony do niestabilizowanego napięcia baterii, przez co pobierały kilka miliamperów nawet przy wyłączonym radiu. W V3S przeniesiono go na stabilizowaną szynę zasilania i pobór zniknął.',
      },
      { type: 'h2', text: 'Co naprawdę dodają V4 i „V4b”' },
      {
        type: 'p',
        text: 'V4 to aktualnie najwyższa rewizja i rozsądny wybór, gdy zaczynasz od zera. Jej przewagi nad V3S dotyczą mechaniki i audio: mocniejsza obudowa i wzmacniacz słuchawkowy. Płytki V4a i V4b dodają jeszcze jedno: wyjście audio SI4732 jest fabrycznie połączone z ESP32, więc radio dekoduje CW i RTTY bez lutowania zworki. Samo dekodowanie to funkcja firmware, którą po prostej przeróbce jednym przewodem uruchomisz też na starszych płytkach; V4b tylko oszczędza ci lutownicy. Nic z tego nie zmienia tego, jak dobrze radio słyszy.',
      },
      { type: 'products', ids: ['1005010439215966', '1005010779433985'] },
      { type: 'h2', text: 'Co sprawdzić przed zakupem' },
      { type: 'p', text: 'Kilka rzeczy ma większe znaczenie niż numerek wersji:' },
      {
        type: 'ul',
        items: [
          'W egzemplarzach z plastikową obudową nadruk AMNVOLT na obudowie to znak oryginalności od samego producenta. Podrabiacze podobno wkładają płytki klasy V1 do niemarkowanych metalowych obudów, więc nie poluj na „metalową V4”: jedyna oficjalna wersja metalowa celowo nie ma żadnego oznaczenia, a nieoznaczona metalowa obudowa to sygnał do sprawdzenia, nie zaleta, na której ci zależy.',
          'Nie ma żadnej V5. Zespół uznaje V4 za wersję zamkniętą, a każdą aukcję z „V5” traktuj jako podróbkę.',
          'Potrzebujesz kabla USB-C z liniami danych, a nie kabla tylko do ładowania, oraz firmware, który możesz zaktualizować do wersji 2.34 lub nowszej.',
          'Gniazdo antenowe to SMA żeńskie, więc każda antena lub adapter, które się nakręcają, muszą mieć końcówkę SMA męską. Zanim coś kupisz, przeczytaj [poradnik o adapterach](/gear/adapters).',
        ],
      },
      {
        type: 'p',
        text: 'Ta wersja firmware to konkretny powód, by zwracać na to uwagę przy zakupie. Sterowanie przez Bluetooth, szybka komenda bezpośredniego strojenia `F` i zdalne sterowanie przez USB, na którym opiera się ta strona, pojawiły się w firmware 2.34, a zdalne USB jest domyślnie wyłączone, dopóki go nie włączysz (Settings, USB Port, Ad hoc). Ponieważ firmware jest otwarty i można go wgrywać, starsza V3S nie zostaje w tyle ze starymi funkcjami; obsługuje te same elementy sterowania 2.34 co V4, poza sztuczkami czysto sprzętowymi, jak fabryczne połączenie do dekodowania. Dłuższą historię znajdziesz w [wersjach firmware](/guides/firmware-versions) i w [łączeniu przez USB lub Bluetooth](/guides/connecting-usb-bluetooth).',
      },
    ],
    products: [
      {
        productId: '1005010439215966',
        sourceUrl: item('1005010439215966'),
        devices: ['ats-mini'],
        label: 'ATS Mini Amnvolt V4B',
        description:
          'Aktualna rewizja ATS Mini i ta, którą warto kupić na start. Realne przewagi nad wcześniejszymi płytkami to obudowa, wzmacniacz słuchawkowy i (w V4a/V4b) fabryczne połączenie audio do dekodowania CW/RTTY na urządzeniu — a nie wyświetlacz czy sam odbiór, które są takie same we wszystkich wersjach. Upewnij się, że aukcja wysyła oryginalną płytkę AMNVOLT.',
      },
      {
        productId: '1005010779433985',
        sourceUrl: item('1005010779433985'),
        devices: ['ats-mini'],
        label: 'ATS Mini v3',
        description:
          'Wcześniejsza rewizja na tej samej platformie SI4732/ESP32-S3, w pełni tu obsługiwana i tańsza opcja. Wybierz V3S, czyli poprawioną płytkę — wczesne zwykłe egzemplarze V3 pobierały prąd nawet po wyłączeniu.',
      },
    ],
  },
  {
    slug: 'antennas',
    title: 'Anteny',
    description:
      'Ulepszenia względem fabrycznej anteny teleskopowej (whip): dłuższy teleskop, przewód przeciwwagi, kompaktowe pętle, anteny aktywne i longwire — oraz która z nich pasuje do twojej sytuacji.',
    category: 'antenna',
    body: [
      {
        type: 'p',
        text: 'Fabryczna antena teleskopowa (whip) wystarcza na FM i silną lokalną stację AM. Na falach krótkich walczy z fizyką: ćwierć długości fali przy 6 MHz to około dwunastu metrów, więc 60-centymetrowy teleskop to maleńki stub pojemnościowy. Radio jest zbudowane dokładnie pod to. Jego wejście antenowe jest celowo wysokoimpedancyjne — to nie port 50 omów — i zestrojone pod krótki whip, a nie pod zasilanie kablem koncentrycznym. Prawie wszystko, co warto wiedzieć o ulepszaniu anteny, wynika z tych dwóch faktów.',
      },
      {
        type: 'note',
        text: 'Najtańsze ulepszenie na fale krótkie nie kosztuje prawie nic: przewód przeciwwagi. Whip „pożycza” twoją dłoń i ciało jako odniesienie masy — dlatego radio często brzmi gorzej na podstawce niż trzymane w ręku. Przypnij kilka metrów przewodu do masy radia, a sygnał i SNR na niższych pasmach wzrosną bardziej, niż zapewni to dodatkowa długość teleskopu.',
      },
      { type: 'h2', text: 'Zacznij tanio: dłuższy whip i przewód masy' },
      {
        type: 'p',
        text: 'Dłuższa antena teleskopowa (whip) to realny zysk na FM i silnych stacjach MW, gdzie może zbliżyć się do rezonansowej ćwierćfali w okolicach 100 MHz. Na falach krótkich przeciwwaga daje więcej niż dodatkowa długość, a przypinany przewód masy poniżej to najbardziej opłacalne ulepszenie na całej tej stronie. Na szybkie wzmocnienie w terenie możesz też przypiąć do teleskopu antenę zwijaną — użyj jej krokodylka, nie wtyczki 3.5 mm, bo to gniazdo w ATS Mini to wyjście audio, a nie wejście antenowe. Wybierz whip z podstawą SMA męską, żeby nakręcał się bezpośrednio.',
      },
      {
        type: 'p',
        text: 'Gdzie przypiąć przewód masy: masą radia jest zewnętrzna metalowa część gniazda SMA, w które wkręca się whip, i radełkowana nakrętka u podstawy whipa, która się na nie nakręca. Przypnij tam, a nie do pręta ani do jego przegubu — przewód na pręcie tylko wydłuża antenę, to sztuczka anteny zwijanej, a nie przeciwwaga. Wystarczy dowolny izolowany przewód, 2 do 5 metrów: przy radiu przewód z krokodylkami na obu końcach, reszta luzem na podłodze, z dala od ładowarek i zasilaczy. Drugiego końca nie podłączaj do niczego, a już na pewno nie do uziemienia z gniazdka, które zwykle wnosi więcej szumu, niż usuwa. Potem porównaj SNR słabej stacji z przewodem i bez niego, wypróbuj też inną długość albo kierunek — to nic nie kosztuje.',
      },
      { type: 'products', ids: ['1005012017197051', '1005012053026120', '32808085878'] },
      { type: 'h2', text: 'Kompaktowe pętle' },
      {
        type: 'p',
        text: 'Mała pętla jest cicha i kierunkowa, co pomaga w pomieszczeniach: obróć ją, by wyciszyć lokalne zakłócenia. Tani „donut” z obwodem drukowanym mieści się w kieszeni, ale bywa nierówny jakościowo, a część egzemplarzy ma zmierzoną wadę cewki, przez którą działa tylko na kilku pojedynczych częstotliwościach. Pasywny YouLoop to pętla, której można zaufać: sprzężona przez balun, bez zasilania i nie przesteruje radia. Jej sygnał wyjściowy jest niski, więc bardziej odwdzięcza się w cichej lokalizacji niż na zatłoczonym paśmie w środku dnia.',
      },
      { type: 'products', ids: ['1005008507275141', '1005007841833372'] },
      { type: 'h2', text: 'Anteny aktywne: więcej sygnału, więcej szumu' },
      {
        type: 'p',
        text: 'Antena aktywna umieszcza wzmacniacz tuż za małą sondą, więc potrafi wydobyć słabe fale krótkie nawet na ograniczonej przestrzeni. Mini Whip to klasyczna płytka pola elektrycznego (E-field); szerokopasmowy aktywny whip pokrywa cały zakres HF; MLA-30+ to pętla aktywna, która zamienia podatność whipa na zakłócenia na cichszy, kierunkowy odbiór pętli na balkonie. Wszystkie trzy wymagają zasilania DC podawanego kablem koncentrycznym, zwykle przez bias-tee, często z USB. Wszystkie trzy potrafią przesterować skromny stopień wejściowy SI4732 i rozrzucić „duchy” sygnałów po pasmach, a każda podaje 50-omowy kabel koncentryczny do wysokoimpedancyjnego gniazda radia, więc mały tłumik w linii albo transformator dopasowujący potrafi uporządkować sytuację. Gdy silne sygnały zaczynają zagłuszać wszystko, w pierwszej kolejności sięgnij po wbudowany [tłumik i AGC](/guides/gain-agc-attenuator).',
      },
      { type: 'products', ids: ['1005008634150165', '1005009820373409', '1005002061156302'] },
      {
        type: 'p',
        text: 'Przy zasilaniu czyhają tanie pułapki. Napięcie musi wędrować tym samym kablem koncentrycznym, który niesie sygnał — i od tego jest bias-tee: MLA-30+ ma go w zestawie, samo Mini Whip nie. Patrz na zakres częstotliwości, nie na cenę. Popularne dziesięciodolarowe moduły zaczynają się od 10 MHz, więc po cichu kasują fale długie, średnie i wszystko poniżej pasma 31 metrów — czyli dokładnie to, po co kupuje się antenę aktywną. Egzemplarz startujący od kiloherców kosztuje więcej i to on pasuje do tego radia.',
      },
      { type: 'products', ids: ['1005006254531161'] },
      { type: 'h2', text: 'Idziemy w większe: longwire' },
      {
        type: 'p',
        text: 'Gdy możesz rozciągnąć na zewnątrz kilka metrów przewodu, end-fed random wire przez transformator dopasowujący 9:1 to tani klasyk — cichszy i mocniejszy niż jakikolwiek whip. Jedno ostrzeżenie dotyczy konkretnie tego radia: łatwo przesterowuje się na długich przewodach, więc nie przesadzaj z długością, dodaj przeciwwagę i korzystaj z tłumika, jeśli zaczną pojawiać się sygnały lustrzane.',
      },
      {
        type: 'p',
        text: 'Dwie tanie części robią z tego eksperyment bezbolesny. Pigtail z wtykiem SMA z jednej strony i krokodylkami z drugiej podpina goły przewód do radia bez lutowania złącza, a balun 1:1 w punkcie zasilania powstrzymuje zewnętrzną stronę oplotu przed zbieraniem szumu elektrycznego mieszkania i podawaniem go prosto do odbiornika.',
      },
      { type: 'products', ids: ['1005006546131583', '1005003328151003', '1005010190654657'] },
      { type: 'h2', text: 'Antena CB 27 MHz' },
      {
        type: 'p',
        text: 'Ta antena jest sprzedawana do CB i jest rezonansowym elementem na 27 MHz, a nie szerokopasmową anteną krótkofalową. Przy odbiorze radio wybacza niedopasowanie, więc działa jako dłuższy element zewnętrzny, który słyszy inne pasma krótkofalowe lepiej niż fabryczny whip. Traktuj ją jak większy whip zestrojony akurat na 11 metrów, a nie jak rozwiązanie uniwersalne.',
      },
      { type: 'products', ids: ['1005007392717883'] },
      { type: 'h2', text: 'Która do twojej sytuacji' },
      {
        type: 'p',
        text: 'Z grubsza: jeśli chcesz tylko lepszego FM, wystarczy dłuższy whip. Jeśli słuchasz w zaszumionym mieszkaniu, YouLoop plus przewód masy pobiją wszystko, co wzmacniane. Jeśli masz balkon lub ogród i chcesz maksimum fal krótkich, drogą w górę jest MLA-30+ albo longwire z transformatorem 9:1. Cokolwiek podłączysz, gniazdo jest SMA żeńskie, więc końcówka anteny musi być SMA męska. Pełniejsze zestawienie sytuacja po sytuacji znajdziesz w poradniku [najlepsza antena do ATS Mini](/guides/best-antenna-for-ats-mini).',
      },
      { type: 'h2', text: 'Z odbiornikiem RTL-SDR' },
      {
        type: 'p',
        text: 'Produkty z tej strony oznaczone RTL-SDR pasują też do odbiornika USB, głównie na fale krótkie z Blog V4 albo przez próbkowanie bezpośrednie (zobacz [fale krótkie na RTL-SDR](/guides/rtl-sdr-hf-reception)). Wejście SMA takiego odbiornika ma 50 omów, więc anteny zasilane kablem koncentrycznym (pętle, anteny aktywne, longwire przez unun 9:1) pasują do niego lepiej niż do ATS Mini. Bias-T odbiornika daje 4,5 V: sprawdź, czy antena aktywna działa przy takim napięciu, zanim na nim polegniesz, i nigdy nie włączaj go z pasywną pętlą. Na VHF i UHF zajrzyj do strony [anteny i filtry do RTL-SDR](/gear/rtl-sdr-antennas).',
      },
      {
        type: 'note',
        text: 'Odłączaj antenę zewnętrzną podczas burzy i wtedy, gdy nie słuchasz. Wyładowanie statyczne przez gniazdo potrafi po cichu „ogłuszyć” stopień wejściowy przenośnego odbiornika, a przypięcie przewodu bezpośrednio do wzmacniacza anteny aktywnej może go uszkodzić.',
      },
    ],
    products: [
      {
        productId: '1005012017197051',
        sourceUrl: item('1005012017197051'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Antena teleskopowa (whip)',
        description:
          'Dłuższa antena teleskopowa (whip) — tanie ulepszenie na FM i silne stacje MW. Na falach krótkich przewód przeciwwagi pomaga bardziej niż długość. Wybierz wersję z podstawą SMA męską, żeby nakręcała się bezpośrednio.',
      },
      {
        productId: '1005012053026120',
        sourceUrl: item('1005012053026120'),
        devices: ['ats-mini'],
        label: 'Przewody z krokodylkami na przeciwwagę',
        description:
          'Przewody z krokodylkami na obu końcach, czyli części do najtańszego ulepszenia na tej stronie. Przypnij jeden do zewnętrznej metalowej części gniazda antenowego i połącz kilka albo dopnij dowolny drut, żeby wyszło kilka metrów przeciwwagi. Sygnał i SNR na falach krótkich zauważalnie wzrosną, najbardziej na podstawce, gdzie whip nie ma ciała, na którym mógłby się „oprzeć”.',
      },
      {
        productId: '32808085878',
        sourceUrl: item('32808085878'),
        devices: ['ats-mini'],
        label: 'Antena zwijana XHDATA AN-80',
        description:
          'Zwijany przewód, który przypina się do rozłożonego whipa na szybkie wzmocnienie w terenie. Użyj krokodylka, nie wtyczki 3.5 mm — to gniazdo w ATS Mini to wyjście audio, a nie wejście antenowe. Zyski są umiarkowane i zależą od miejsca, a cienki przewód wymaga ostrożności.',
      },
      {
        productId: '1005008507275141',
        sourceUrl: item('1005008507275141'),
        devices: ['ats-mini'],
        label: 'Mini antena pętlowa („donut”)',
        description:
          'Kompaktowa pasywna pętla do słuchania w terenie tam, gdzie długi przewód jest niepraktyczny. Tanie pętle z obwodem drukowanym mocno różnią się jakością, więc przeczytaj poradnik, zanim którejś zaufasz — YouLoop to bezpieczniejsza kompaktowa pętla.',
      },
      {
        productId: '1005007841833372',
        sourceUrl: item('1005007841833372'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Pasywna pętla magnetyczna YouLoop',
        description:
          'Pasywna pętla magnetyczna (konstrukcja YouLoop). Bez zasilania, bardzo niski szum i nie przesteruje radia — o wiele bardziej godna zaufania kompaktowa pętla niż tani donut. Najlepsza w pomieszczeniach na niższych pasmach; jej sygnał wyjściowy jest niski, więc odwdzięcza się w cichym miejscu. Wybierz wersję SMA, tak aby końcówka była SMA męska.',
      },
      {
        productId: '1005008634150165',
        sourceUrl: item('1005008634150165'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Antena aktywna Mini Whip',
        description:
          'Mała aktywna (zasilana) antena pola elektrycznego (E-field), która słyszy ponad swój rozmiar na LW/MW/SW w ciasnych miejscach. Wymaga zasilania DC podawanego kablem koncentrycznym (bias-tee) i najlepiej czuje się z dala od domowych zakłóceń elektrycznych.',
      },
      {
        productId: '1005009820373409',
        sourceUrl: item('1005009820373409'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Aktywny bicz 100 kHz – 30 MHz',
        description:
          'Szerokopasmowy bicz aktywny: krótki element teleskopowy na module wzmacniacza, zakres 100 kHz–30 MHz. Mocny jak na swój rozmiar, z typowymi zastrzeżeniami — potrzebuje własnego zasilania 9–15 V i może przesterować się w pobliżu silnych sygnałów.',
      },
      {
        productId: '1005002061156302',
        sourceUrl: item('1005002061156302'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Aktywna antena pętlowa MLA-30+',
        description:
          'Niedroga aktywna pętla odbiorcza na balkon lub dach, zasilana przez USB poprzez bias-tee. Tnie miejski szum elektryczny tak, jak robią to pętle, ale służy wyłącznie do odbioru, może przesterować się w pobliżu silnych nadajników i naprawdę potrzebuje montażu na zewnątrz, żeby błysnąć.',
      },
      {
        productId: '1005006546131583',
        sourceUrl: item('1005006546131583'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Zestaw unun 9:1 + longwire',
        description:
          'Transformator dopasowujący 9:1 do anteny end-fed random wire — klasyczne tanie zewnętrzne ulepszenie HF, cichsze i mocniejsze niż fabryczny whip. Nie przesadzaj z długością przewodu i korzystaj z tłumika radia, bo długie przewody przesterowują stopień wejściowy.',
      },
      {
        productId: '1005007392717883',
        sourceUrl: item('1005007392717883'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Antena CB 27 MHz',
        description:
          'Rezonansowa antena na 27 MHz (11 m). Nie jest szerokopasmowa, ale jako dłuższy element zewnętrzny słyszy inne pasma krótkofalowe lepiej niż fabryczny whip.',
      },
      {
        productId: '1005006254531161',
        sourceUrl: item('1005006254531161'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Bias-tee, 50 kHz – 500 MHz',
        description:
          'Podaje napięcie stałe kablem koncentrycznym, żeby zasilić Mini Whip albo aktywny bicz, a kondensator blokujący trzyma to napięcie z dala od radia. Cały sens tego modelu to zakres: większość tanich bias-tee zaczyna się od 10 MHz i po cichu odcina fale długie, średnie i dolne pasma krótkofalowe.',
      },
      {
        productId: '1005003328151003',
        sourceUrl: item('1005003328151003'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Przewód SMA na krokodylki',
        description:
          'Krótki pigtail RG316: wtyk SMA męski z jednej strony, dwa krokodylki z drugiej. Podpina przewód random wire i przeciwwagę do gniazda radia bez lutowania i bez stosu przejściówek — najszybszy sposób, żeby spróbować longwire przed inwestycją w złącza.',
      },
      {
        productId: '1005010190654657',
        sourceUrl: item('1005010190654657'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Balun 1:1 / dławik prądu wspólnego',
        description:
          'Transformator 1:1, który powstrzymuje zewnętrzną stronę oplotu przed pracą jako osobna antena. To właśnie zbieranie sygnału przez oplot zwykle sprawia, że antena zewnętrzna brzmi w mieszkaniu głośniej szumem, niż powinna. Odbierasz, więc moce podane w aukcji możesz zignorować.',
      },
    ],
  },
  {
    slug: 'adapters',
    title: 'Adaptery i złącza antenowe',
    description:
      'Jak podłączyć do ATS Mini większą lub inną antenę i nie kupić złego złącza — zasada SMA męskiego, pułapka RP-SMA i który adapter do czego służy.',
    category: 'adapter',
    // Surfaced prominently on the page — the single most common buying mistake.
    note:
      'W każdym adapterze z tej strony końcówka wkręcana w ATS Mini musi być SMA męska — ta z małym środkowym pinem (gniazdo radia to SMA żeńskie). Uważaj na RP-SMA, które wygląda identycznie, ale ma zamieniony pin z gniazdem i się nie skręci.',
    body: [
      {
        type: 'p',
        text: 'Jedna zasada oszczędza tu większość pieniędzy i frustracji. Gniazdo ATS Mini to SMA żeńskie, więc wszystko, co na nie nakręcasz, musi kończyć się SMA męskim: złączem z małym złotym pinem pośrodku i obracającą się radełkowaną nakrętką. Zapomnij o gwintach. Gniazdo radia to ta część z widocznym gwintem zewnętrznym, więc patrz na styk środkowy. Pin oznacza męskie — i tego właśnie chcesz.',
      },
      {
        type: 'note',
        text: 'Uważaj na RP-SMA. Wygląda identycznie jak zwykłe SMA, ale pin i gniazdo są zamienione, więc się nie skręci, a tanie aukcje z marketplace’ów czasem wysyłają je, gdy prosisz o „SMA”. Poznasz po styku środkowym: standardowe SMA męskie ma pin, RP-SMA męskie ma otwór. Sprawdź zdjęcie przed zakupem.',
      },
      { type: 'h2', text: 'Który adapter do czego' },
      {
        type: 'p',
        text: 'Adapter dobieraj po tym, co jest na drugim końcu — po złączu twojej anteny. Antena zewnętrzna zasilana kablem koncentrycznym potrzebuje adaptera SMA męskie–koncentryk (sprawdź, jakiego złącza faktycznie używa twoja linia zasilająca). Stara antena TV lub FM z wtykiem Belling-Lee (PAL) potrzebuje adaptera SMA męskie–TV. Antena krótkofalarska lub CB prawie zawsze kończy się wtykiem PL-259, więc adapter SMA męskie–SO-239 to twój most do prawdziwego zewnętrznego przewodu HF. Do sprzętu z BNC, jak skanery i przewody pomiarowe, pojedynczy adapter SMA męskie–BNC żeńskie jest czystszym rozwiązaniem niż zgadywanie płci złącza z zestawu-niespodzianki.',
      },
      { type: 'products', ids: ['1005005250962100', '33024824163', '1005007489549903', '1005012211442602'] },
      { type: 'h2', text: 'Odciążenie i część ratunkowa' },
      {
        type: 'p',
        text: 'Adapter kątowy pozwala wyprowadzić kabel w bok zamiast prosto do góry, odciążając gniazdo radia, gdy trzymasz je w ręku albo stoi na podstawce. Dokłada jedno złącze, więc odrobinę sygnału, ale chroni gniazdo. A jeśli już masz antenę lub pigtail z RP-SMA — częste w częściach wywodzących się ze sprzętu Wi-Fi — i nie chce się nakręcić, ratuje je adapter RP-SMA–SMA. Sprawdź styki środkowe na zdjęciu aukcji, bo płeć złącza RP-SMA jest odwrócona.',
      },
      { type: 'products', ids: ['1005008505883427', '1005011550954308'] },
      { type: 'h2', text: 'Mieszane zestawy adapterów' },
      {
        type: 'p',
        text: 'Zestawy-niespodzianki przydają się, gdy nie wiesz, jakiej kombinacji potrzebujesz, ale to właśnie w zestawie najłatwiej znów pomylić płeć złącza — znajdź więc tę jedną część, której naprawdę potrzebujesz, potwierdź środkowy pin i zignoruj resztę. Jeden zestaw w zupełności wystarczy; nie potrzebujesz trzech. Jeśli zacząłeś składać własne przewody, workiem pigtaili RG316 i złączy zaciskanych robisz to samo, tyle że dla kabla, nie dla adapterów.',
      },
      { type: 'products', ids: ['1005005548457079', '1005004025178430', '1005006123157228', '1005008594146017', '1005004025232679'] },
      { type: 'h2', text: 'Ujarzmianie 50-omowej linii' },
      {
        type: 'p',
        text: 'Wejście radia jest wysokoimpedancyjne, a anteny na kablu koncentrycznym mają 50 omów, więc te dwie strony nigdy się do końca nie dogadają, a niedopasowanie objawia się sygnałami pojawiającymi się tam, gdzie ich być nie powinno. Obciążenie 50 omów to najtańsza rzecz, jaką możesz w to rzucić: powieś je na trójniku, żeby linia zobaczyła sensowną impedancję, albo wkręć wprost w radio i posłuchaj jego własnego progu szumów bez anteny. Ta druga sztuczka odpowiada na pytanie, nad którym ludzie siedzą tygodniami — czy trzaski przychodzą kablem, czy powstają w środku radia.',
      },
      { type: 'products', ids: ['1005009195250750'] },
      {
        type: 'note',
        text: 'Każdy adapter w torze kosztuje odrobinę sygnału i dodaje połączenie, które może się poluzować, więc gdy możesz, kupuj antenę z natywnym wtykiem SMA męskim, a po adaptery sięgaj tylko po to, by podłączyć sprzęt, który już masz. Jeszcze jeden niuans: ponieważ wejście radia jest wysokoimpedancyjne, a nie 50-omowe, podanie mu prawdziwej 50-omowej anteny na kablu koncentrycznym może dodać niedopasowanie i zakłócenia. Terminator 50 omów albo mały (około 3 dB) tłumik w linii często pomaga bardziej, niż kosztuje.',
      },
      {
        type: 'p',
        text: 'Ta sama zasada dotyczy odbiornika RTL-SDR: RTL-SDR Blog V3 i V4 też mają gniazdo SMA żeńskie, więc wszystko tutaj, co kończy się wtykiem SMA męskim, do nich pasuje. W odbiorniku USB wejście to zwykły port 50 omów, więc anteny na kablu koncentrycznym pasują do niego bez sztuczki z terminatorem. Tanie odbiorniki bez marki często mają zamiast tego małe gniazdo MCX i potrzebują pigtaila MCX–SMA.',
      },
      {
        type: 'p',
        text: 'Jeśli nie masz jeszcze wybranej anteny, zacznij od [poradnika o antenach](/gear/antennas).',
      },
    ],
    products: [
      {
        productId: '1005005250962100',
        sourceUrl: item('1005005250962100'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Adapter SMA-M na koncentryk',
        description:
          'Łączy antenę zasilaną kablem koncentrycznym (zewnętrzną lub większą) z radiem. Wybierz wariant SMA męski — końcówkę ze środkowym pinem — pasujący do gniazda.',
      },
      {
        productId: '33024824163',
        sourceUrl: item('33024824163'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Adapter SMA-M na antenę TV',
        description:
          'Podaje sygnał z anteny TV lub FM (Belling-Lee/IEC) do ATS Mini. SMA męskie, ze środkowym pinem, od strony radia.',
      },
      {
        productId: '1005007489549903',
        sourceUrl: item('1005007489549903'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Adapter SMA-M na SO-239 (UHF)',
        description:
          'SMA męskie na SO-239 (UHF żeńskie) — most do anten krótkofalarskich i CB, które prawie zawsze kończą się wtykiem PL-259. Nakręca się na radio i przyjmuje linię z PL-259; standardowy krok w stronę prawdziwego zewnętrznego przewodu HF. Aukcja sprzedaje kilka kombinacji, więc wybierz sztukę SMA-męskie na SO-239-żeńskie.',
      },
      {
        productId: '1005012211442602',
        sourceUrl: item('1005012211442602'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Adapter SMA-M na BNC żeńskie',
        description:
          'SMA męskie na BNC żeńskie — pojedyncza, jednoznaczna część do anten i kabli zakończonych BNC (skanery, przewody pomiarowe). 50 omów, środkowy pin od strony radia. Czystsze rozwiązanie niż zgadywanie płci złącza z zestawu-niespodzianki.',
      },
      {
        productId: '1005008505883427',
        sourceUrl: item('1005008505883427'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Adapter kątowy SMA',
        description:
          'Kątowy adapter SMA męskie–żeńskie. Pozwala wyprowadzić kabel w bok zamiast prosto do góry, odciążając gniazdo radia. Dokłada jedno złącze, więc odrobinę strat, ale chroni gniazdo.',
      },
      {
        productId: '1005011550954308',
        sourceUrl: item('1005011550954308'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Adapter RP-SMA na SMA',
        description:
          'Do ratowania anteny o odwróconej polaryzacji złącza, którą już masz — RP-SMA jest częste w częściach wywodzących się ze sprzętu Wi-Fi i nie skręci się z radiem. Sprawdź styki środkowe na zdjęciu, bo płeć złącza RP-SMA jest odwrócona. Czyściej jest kupić właściwą antenę, ale ten adapter ratuje niedopasowaną.',
      },
      {
        productId: '1005005548457079',
        sourceUrl: item('1005005548457079'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Zestaw adapterów BNC',
        description:
          'Do anten i kabli zakończonych BNC. Wybierz część z końcówką SMA męską (środkowy pin) od strony radia — pojedynczy adapter SMA męskie–BNC żeńskie powyżej to zwykle czystszy wybór.',
      },
      {
        productId: '1005004025178430',
        sourceUrl: item('1005004025178430'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Zestaw adapterów SMA (zestaw 1)',
        description:
          'Mieszany zestaw adapterów SMA. Użyj części, której koniec od strony radia jest SMA męski (środkowy pin); jeden zestaw zwykle wystarczy.',
      },
      {
        productId: '1005006123157228',
        sourceUrl: item('1005006123157228'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Zestaw adapterów SMA (zestaw 2)',
        description:
          'Kolejna aukcja z mieszanym zestawem adapterów SMA. Ta sama zasada: SMA męskie, ze środkowym pinem, od strony radia.',
      },
      {
        productId: '1005008594146017',
        sourceUrl: item('1005008594146017'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Zestaw adapterów SMA (zestaw 3)',
        description:
          'Trzecia opcja zestawu adapterów SMA. Wybierz wariant, który od strony radia ma końcówkę SMA męską.',
      },
      {
        productId: '1005004025232679',
        sourceUrl: item('1005004025232679'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Zestaw pigtaili i złączy RG316',
        description:
          'Pigtaile RG316 i złącza zaciskane SMA/RP-SMA do składania własnych krótkich przewodów. Warto, gdy zaczynasz budować anteny, a nie tylko podpinać gotowe — ostrzeżenie o RP-SMA powyżej dotyczy każdej sztuki w woreczku.',
      },
      {
        productId: '1005009195250750',
        sourceUrl: item('1005009195250750'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Terminator 50 omów (2 szt.)',
        description:
          'Para 50-omowych obciążeń sztucznych na SMA męskie. Jedno na trójniku daje linii koncentrycznej sensowną impedancję, a wkręcone wprost w radio pozwala posłuchać jego własnego progu szumów bez anteny — najszybszy sposób, żeby stwierdzić, czy trzaski schodzą kablem, czy wychodzą z radia. W odbiorniku RTL-SDR zastępuje antenę przy pomiarze filtra tunera (z wyłączonym bias-T).',
      },
    ],
  },
  {
    slug: 'accessories',
    title: 'Akcesoria i narzędzia',
    description:
      'Dodatki, dzięki którym z ATS Mini i odbiornikiem RTL-SDR żyje się przyjemniej — podstawka, uchwyt antenowy, właściwe kable, dobre słuchawki, przedłużacz koncentryczny i blokada DC do odbiornika oraz narzędzie do strojenia anten.',
    category: 'accessory',
    body: [
      {
        type: 'p',
        text: 'Prosto z pudełka ATS Mini jest dobre. Garść tanich dodatków sprawia, że przyjemniej się je nosi i przyjemniej go słucha, a jeden z najbardziej przydatnych wcale nie jest gadżetem. To właściwy kabel. Kompletujesz wszystko od zera? [Lista zestawu startowego](/guides/ats-mini-starter-kit) zbiera cały zestaw w jednym miejscu. Odbiornik RTL-SDR potrzebuje kilku własnych kabli, opisanych niżej na tej stronie.',
      },
      { type: 'h2', text: 'Podstawka i uchwyt' },
      {
        type: 'p',
        text: 'Podstawka z druku 3D ustawia radio pod czytelnym kątem na biurku. Wydruki różnią się między sprzedawcami, a obudowy V3 i V4 nieznacznie różnią się wymiarami, więc sprawdź, czy z aukcji wynika dopasowanie do twojej rewizji. Mała podstawa magnetyczna pozwala przyczepić whipa do stalowej barierki, kaloryfera czy dachu auta i go wycelować. To jednak uchwyt mechaniczny. Na falach krótkich whip jest sondą pojemnościową, nie zestrojonym monopolem, więc nie oczekuj, że metal zadziała jak porządna płaszczyzna masy (ground plane). Tam, gdzie nie ma się czego chwycić magnesem, tę samą robotę wykona zacisk sprężynowy z główką kulową — na barierce balkonu, karniszu albo gałęzi. To zwykły sposób, w jaki ludzie wieszają Mini Whipa albo pętlę na zewnątrz.',
      },
      { type: 'products', ids: ['1005009996057718', '1005006202979809', '1005006389520462'] },
      { type: 'h2', text: 'Kabel, który nie jest gadżetem' },
      {
        type: 'p',
        text: 'ATS Mini ładuje się i wgrywa firmware przez ten sam port USB-C, a mnóstwo tanich kabli przenosi tylko zasilanie. Jeśli aktualizacja firmware albo zdalne sterowanie USB z tej strony nie chce się połączyć, zwykle winowajcą jest kabel tylko do ładowania, a nie radio. Sprawdzony, krótki kabel do transmisji danych eliminuje zgadywanie. Zobacz [łączenie przez USB lub Bluetooth](/guides/connecting-usb-bluetooth).',
      },
      { type: 'products', ids: ['1005008686189196'] },
      { type: 'h2', text: 'Słuchawki i wzmacniacz słuchawkowy' },
      {
        type: 'p',
        text: 'ATS Mini ma gniazdo 3.5 mm napędzane wbudowanym wzmacniaczem słuchawkowym, więc przyzwoite słuchawki naprawdę się opłacają. Fale krótkie i SSB kryją się głęboko w szumie, a w miarę porządny zestaw pozwala wsłuchać się w sygnał, zamiast obok niego przechodzić. KZ Castor to tani, dwuprzetwornikowy zestaw z regulacją, za jakieś szesnaście dolarów, z małymi przełącznikami, którymi ujarzmisz syczące fale krótkie; jest też droższa wersja Pro, jeśli chcesz. Jeśli twój telefon nie ma już gniazda słuchawkowego, dongiel DAC USB-C, na przykład JCally JM12, pozwoli podłączyć do niego te same słuchawki; samo radio go nie potrzebuje, bo ma własne wyjście 3.5 mm. JM12 ma też drugie zastosowanie, opisane w następnej sekcji: obsługuje mikrofon słuchawkowy, więc przez niego wprowadzisz dźwięk radia do komputera.',
      },
      { type: 'products', ids: ['1005006995780652', '1005008878873162'] },
      { type: 'h2', id: 'audio-capture', text: 'Jak wprowadzić dźwięk radia do komputera' },
      {
        type: 'p',
        text: 'Żeby nagrać to, co słyszysz, albo uruchomić dekodery cyfrowe w przeglądarce, komputer potrzebuje dźwięku radia jako wejścia. Sposób zależy od gniazd, jakie masz. Komputer stacjonarny z osobnym wejściem mikrofonowym (zwykle różowym) jest prosty: poprowadź kabel 3,5 mm z wyjścia słuchawkowego radia wprost do niego, a pojawi się jako wejście do wyboru. To jednak wejście mikrofonowe, więc ścisz radio, bo inaczej poziom przesteruje i zniekształci dźwięk.',
      },
      {
        type: 'p',
        text: 'Laptop albo Mac to przypadek kłopotliwy. Nowoczesne maszyny mają jedno gniazdo combo 3,5 mm i w chwili włożenia kabla przełącza się ono w tryb wyjścia — więc radio w ogóle nie pojawi się jako wejście. Uczciwym rozwiązaniem jest adapter USB audio, który daje przeglądarce własne wejście do wyboru. Mała karta USB z wejściem mikrofonowym 3,5 mm załatwia sprawę za kilka dolarów; to wejście mikrofonowe, więc trzymaj radio cicho, a poziom będzie w porządku. Jeśli zależy Ci na nagrywaniu albo dekodowaniu, poszukaj zamiast tego adaptera z prawdziwym wejściem liniowym — przyjmuje wyjście radia na jego własnym poziomie, bez kombinowania.',
      },
      { type: 'products', ids: ['1005006519284690'] },
      {
        type: 'p',
        text: 'Tę samą robotę wykona JCally JM12 z sekcji o słuchawkach, bo obsługuje też mikrofon słuchawkowy na wtyku 4-pinowym (TRRS). Wepnij do dongla adapter mikrofonowy TRS→TRRS, a zwykłym kablem 3,5 mm jack–jack połącz wyjście słuchawkowe radia z gniazdem adaptera. Komputer zobaczy wtedy JM12 jako wejście USB do wyboru w przeglądarce. Na tym właśnie zestawie testowano udostępnianie radia w tej aplikacji, przy głośności, na której udostępnianie blokuje radio (47 z 63), i nic nie przesterowało. Sygnał jest mono i na poziomie mikrofonowym, co wystarcza do słuchania i do udostępniania radia. Uważaj na kierunek: adapter musi mieć z jednej strony gniazdo 3-pinowe, a z drugiej wtyk 4-pinowy. Odwrotny, z wtykiem 3-pinowym i gniazdem 4-pinowym, służy do wpinania słuchawek z mikrofonem w stare gniazdo i tu nie zadziała.',
      },
      { type: 'products', ids: ['1005006815821304', '32775787805'] },
      {
        type: 'p',
        text: 'Jeden objaw wart jest nazwania, bo wygląda na zepsuty adapter, a nim nie jest. Jeśli w nagraniu siedzi równy przydźwięk sieciowy albo próg szumów podnosi się w chwili podpięcia laptopa do ładowarki, to pętla masy: radio i komputer są spięte jednocześnie kablem audio i siecią, a prąd płynie ekranem. Izolator USB między komputerem a kartą dźwiękową przerywa tę drogę. Kupuj go pod ten objaw, nie z zasady.',
      },
      { type: 'products', ids: ['1005007724533703'] },
      {
        type: 'note',
        text: 'Adapter TRS→TRRS nie zastąpi dongla USB. Wpięty bezpośrednio w gniazdo combo MacBooka nie działa, więc Mac i tak potrzebuje adaptera USB: karty dźwiękowej albo JM12 opisanych wyżej.',
      },
      { type: 'h2', id: 'rtl-sdr-usb', text: 'Kable do odbiornika RTL-SDR' },
      {
        type: 'p',
        text: 'Komputer jest silnym źródłem szumu radiowego, a odbiornik RTL-SDR wpięty prosto w niego słyszy go w całości. Przedłużacz USB o długości metra albo dwóch pozwala położyć odbiornik przy oknie, bliżej anteny, i odbiornik przestaje podważać port. Zatrzaskowy ferryt na przewodzie USB, blisko odbiornika, tłumi szum wędrujący po kablu; drugi na kablu koncentrycznym też pomaga, a te same ferryty działają na przewodzie USB do ATS Mini. Izolatora ADuM3160 z części o dźwięku nie wstawiaj w ten tor: obsługuje tylko tryb full-speed i nie przeniesie strumienia próbek.',
      },
      { type: 'products', ids: ['4000693349847', '1005008285063310'] },
      {
        type: 'p',
        text: 'Chrome na Androidzie otwiera odbiornik przez przejściówkę USB OTG: USB-C po stronie telefonu, gniazdo USB-A dla odbiornika. Jeśli odbiornik ciągle się rozłącza, telefon nie daje wystarczająco dużo prądu; wstaw między nie koncentrator USB z własnym zasilaniem. Krok ze sterownikiem w każdym systemie opisują [pierwsze kroki z RTL-SDR](/guides/rtl-sdr-getting-started).',
      },
      { type: 'products', ids: ['1005007261005244'] },
      { type: 'h2', text: 'Kabel koncentryczny i blokada DC do odbiornika' },
      {
        type: 'p',
        text: 'Większość anten do odbiornika ma krótki, cienki przewód. Żeby wynieść antenę wyżej i poza pokój, między przewód anteny a odbiornik wstaw przedłużacz koncentryczny z wtykiem SMA na jednym końcu i gniazdem SMA na drugim. RG58 wystarczy na VHF; na UHF i przy 1090 MHz traci wyraźnie więcej, więc tam trzymaj odcinki krótkie albo przy długim daj [LNA](/gear/rtl-sdr-antennas) od strony anteny. Przejściówki na inne złącza są na [stronie o przejściówkach](/gear/adapters).',
      },
      {
        type: 'p',
        text: 'Blokada DC przepuszcza sygnał i zatrzymuje prąd stały. Wstawiona między odbiornik a antenę, która zwiera DC, na przykład pętlę, dipol pętlowy albo uziemioną antenę pionową, sprawia, że przez pomyłkę włączony bias-T nie wpuści w nią prądu. Zatrzymuje też zasilanie z bias-T do LNA albo anteny aktywnej, więc w taki tor jej nie wstawiaj.',
      },
      { type: 'products', ids: ['1005002652419828', '1005001768725445'] },
      { type: 'h2', text: 'NanoVNA — i do czego naprawdę służy' },
      {
        type: 'p',
        text: 'Tu większość blogów się myli. Wejście antenowe ATS Mini jest z założenia wysokoimpedancyjne, nie 50-omowe, więc NanoVNA — przyrząd 50-omowy — nie zmierzy sensownie samego radia ani krótkiego whipa. Do czego się nadaje: do anten, które budujesz — strojenia pętli lub dipola do rezonansu i sprawdzania, czy tajemniczy adapter albo odcinek kabla koncentrycznego jest stratny. Jeśli lubisz budować anteny, to świetne narzędzie. Jeśli chcesz tylko słuchać, możesz je spokojnie pominąć.',
      },
      { type: 'products', ids: ['1005006860799924'] },
      { type: 'h2', text: 'Ostatnie kilka dolarów' },
      {
        type: 'p',
        text: 'Dwa drobiazgi domykają zestaw. Twardy futerał sprawia, że radio i zapasowy whip nie obijają się w plecaku — bo tak właśnie najczęściej gnie się whipy. Arkusz folii ochronnej przycięty pod panel 1.9 cala kosztuje tyle co kawa; nikt nie sprzedaje takiej przyciętej pod ten ekran, więc kupujesz arkusz i tniesz sam. Jeśli używasz anteny aktywnej, potrzebuje ona [bias-tee](/gear/antennas) do zasilania — ten mieszka przy antenach.',
      },
      { type: 'products', ids: ['1005012488537023', '1005011898326705'] },
    ],
    products: [
      {
        productId: '1005009996057718',
        sourceUrl: item('1005009996057718'),
        devices: ['ats-mini'],
        label: 'Podstawka ATS Mini z druku 3D',
        description:
          'Biurkowa podstawka z druku 3D, ustawiająca ATS Mini pod wygodnym kątem. Sprawdź, czy jest dopasowana do twojej rewizji obudowy (V3 i V4 nieznacznie się różnią).',
      },
      {
        productId: '1005006202979809',
        sourceUrl: item('1005006202979809'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Mała magnetyczna podstawa antenowa',
        description:
          'Kompaktowa podstawa magnetyczna do przyczepienia whipa do dowolnej stalowej powierzchni — barierki balkonu, dachu auta, kaloryfera. Mechaniczny uchwyt do celowania whipem, a nie płaszczyzna masy RF.',
      },
      {
        productId: '1005008686189196',
        sourceUrl: item('1005008686189196'),
        devices: ['ats-mini'],
        label: 'Krótki kabel USB-C do transmisji danych',
        description:
          'Krótki kabel USB-C z liniami danych — mało efektowne rozwiązanie najczęstszego problemu z ATS Mini. Radio wgrywa firmware i obsługuje zdalne sterowanie USB przez ten port, a wiele tanich kabli przenosi tylko zasilanie. Trzymaj w torbie sprawdzony kabel do danych.',
      },
      {
        productId: '1005006995780652',
        sourceUrl: item('1005006995780652'),
        devices: ['ats-mini'],
        label: 'Słuchawki dokanałowe KZ Castor',
        description:
          'Dokanałowe KZ Castor — tani, dwuprzetwornikowy zestaw z regulacją, który na radiu brzmi znacznie powyżej swojej ceny, a przy okazji służy jako przewodowe słuchawki do telefonu.',
      },
      {
        productId: '1005008878873162',
        sourceUrl: item('1005008878873162'),
        devices: ['ats-mini'],
        label: 'JCally JM12, DAC USB-C',
        description:
          'Dongiel DAC USB-C, który obsługuje też mikrofon słuchawkowy na wtyku 4-pinowym. W telefonie bez gniazda słuchawkowego napędza słuchawki, a z adapterem TRS→TRRS wprowadza dźwięk radia do komputera jako wejście USB. Na nim testowano udostępnianie radia w tej aplikacji.',
      },
      {
        productId: '1005006519284690',
        sourceUrl: item('1005006519284690'),
        devices: ['ats-mini'],
        label: 'Karta USB audio (wejście mikrofonowe)',
        description:
          'Mała karta USB z wejściem mikrofonowym 3,5 mm — ratunek, gdy komputer nie ma wejścia liniowego albo ma tylko gniazdo combo w laptopie/Macu, które daje wyłącznie wyjście. Daje przeglądarce wejście USB do wyboru, którym przechwycisz radio. Wejście jest na poziomie mikrofonowym, więc ścisz radio, żeby nie przesterować.',
      },
      {
        productId: '1005006815821304',
        sourceUrl: item('1005006815821304'),
        devices: ['ats-mini'],
        label: 'Adapter mikrofonowy TRS→TRRS',
        description:
          'Krótki przewód z gniazdem 3,5 mm 3-pinowym z jednej strony i kątowym wtykiem 4-pinowym z drugiej. Wtyk wchodzi do JCally JM12, a zwykły kabel 3,5 mm jack–jack biegnie z radia do gniazda. Sprawdź kierunek na aukcji: wtyk 3-pinowy z gniazdem 4-pinowym to wersja odwrotna i tu nie zadziała. Sam, wpięty w gniazdo combo Maca, też nie działa.',
      },
      {
        productId: '32775787805',
        sourceUrl: item('32775787805'),
        devices: ['ats-mini'],
        label: 'Kabel audio 3,5 mm Vention',
        description:
          'Zwykły kabel 3,5 mm jack–jack, z jednym wtykiem prostym i jednym kątowym. Łączy wyjście słuchawkowe radia z adapterem TRS→TRRS albo bezpośrednio z wejściem mikrofonowym komputera stacjonarnego. Aukcja ma kilka długości; na biurko wystarczy krótki.',
      },
      {
        productId: '1005006389520462',
        sourceUrl: item('1005006389520462'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Uchwyt zaciskowy z główką kulową',
        description:
          'Zacisk sprężynowy z główką kulową 360° — zwykły sposób na powieszenie Mini Whipa, pętli albo whipa na barierce balkonu, karniszu czy gałęzi. Czysta mechanika: celuje anteną i trzyma ją nieruchomo, po stronie RF nie robi nic.',
      },
      {
        productId: '1005007724533703',
        sourceUrl: item('1005007724533703'),
        devices: ['ats-mini'],
        label: 'Izolator USB audio (ADUM3160)',
        description:
          'Izolacja galwaniczna między komputerem a kartą dźwiękową USB, która wycina przydźwięk sieciowy i trzaski ładowarki wnoszone przez wspólną masę. Tylko USB full-speed (12 Mbps): do dongla audio w sam raz, ale nie wpinaj go w tor, gdy wgrywasz firmware.',
      },
      {
        productId: '1005012488537023',
        sourceUrl: item('1005012488537023'),
        devices: ['ats-mini'],
        label: 'Twardy futerał EVA',
        description:
          'Zapinany na suwak, odporny na wstrząsy futerał na radio, zapasowego whipa i kabel. Nic odkrywczego — po prostu whip nie łamie się w plecaku.',
      },
      {
        productId: '1005011898326705',
        sourceUrl: item('1005011898326705'),
        devices: ['ats-mini'],
        label: 'Uniwersalna folia ochronna',
        description:
          'Folia ochronna do przycięcia. Nikt nie sprzedaje takiej gotowej pod panel 1.9 cala, więc kupujesz arkusz i tniesz sam: zaznacz obszar wyświetlacza, tnij włos do środka linii i wyczyść ekran przed naklejeniem.',
      },
      {
        productId: '4000693349847',
        sourceUrl: item('4000693349847'),
        devices: ['rtl-sdr'],
        label: 'Przedłużacz USB UGREEN (A męski na A żeński)',
        description:
          'Ekranowany przedłużacz USB-A w kilku długościach. Wybierz 1–2 m: wystarczy, żeby odsunąć odbiornik od komputera, a jest dość krótki dla szybkiego USB, którego potrzebuje strumień.',
      },
      {
        productId: '1005008285063310',
        sourceUrl: item('1005008285063310'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'Zatrzaskowe rdzenie ferrytowe (20 szt., 3,5–13 mm)',
        description:
          'Zatrzaskowe ferryty w pięciu rozmiarach. Załóż jeden na przewód USB tuż przy odbiorniku i jeden na kabel koncentryczny, żeby stłumić szum wędrujący po kablach; tak samo działają na przewodzie USB do ATS Mini.',
      },
      {
        productId: '1005007261005244',
        sourceUrl: item('1005007261005244'),
        devices: ['rtl-sdr'],
        label: 'Przejściówka OTG UGREEN z USB-C na USB-A',
        description:
          'Mała przejściówka z wtykiem USB-C i gniazdem USB-A do podłączenia odbiornika RTL-SDR do telefonu z Androidem albo laptopa z USB-C.',
      },
      {
        productId: '1005002652419828',
        sourceUrl: item('1005002652419828'),
        devices: ['rtl-sdr'],
        label: 'Przedłużacz SMA na kablu RG58 (BEVOTOP)',
        description:
          'Przewód 50 Ω RG58 z oficjalnego sklepu BEVOTOP, od 20 cm do 20 m. Wybierz wariant „SMA M to SMA F”: oferta obejmuje też wersje RP-SMA, które nie pasują do odbiornika ani jego anten.',
      },
      {
        productId: '1005001768725445',
        sourceUrl: item('1005001768725445'),
        devices: ['rtl-sdr'],
        label: 'Blokada DC na SMA (BEVOTOP)',
        description:
          'Blokada DC z wtykiem i gniazdem SMA, opisana na DC do 6 GHz przy 50 Ω. Trzyma 4,5 V z bias-T z dala od anteny, która zwiera DC. Oferta nie podaje dolnej granicy częstotliwości, więc zanim zostawisz ją w torze na falach krótkich, sprawdź, jak tam działa.',
      },
      {
        productId: '1005006860799924',
        sourceUrl: item('1005006860799924'),
        devices: ['ats-mini', 'rtl-sdr'],
        label: 'NanoVNA',
        description:
          'Wektorowy analizator sieci NanoVNA — do budowy i strojenia anten rezonansowych (pętla, dipol) oraz sprawdzania kabli koncentrycznych i adapterów. Narzędzie 50-omowe, więc nie zmierzy wysokoimpedancyjnego wejścia samego radia. Sprzęt dla entuzjasty, a nie obowiązkowy.',
      },
    ],
  },
  {
    slug: 'rtl-sdr-receivers',
    title: 'Wersje odbiornika RTL-SDR',
    description:
      'Jaki odbiornik RTL-SDR kupić do przeglądarki: zestaw RTL-SDR Blog V3, sam odbiornik albo V3C z USB-C, nowy V4L (Lite) i co się stało z V4.',
    category: 'radio',
    body: [
      {
        type: 'p',
        text: 'RTL-SDR to odbiornik na USB, który zamienia wycinek widma radiowego w próbki demodulowane przez komputer. W tej aplikacji działa prosto w Chrome, Edge albo Operze przez WebUSB, bez instalowania czegokolwiek poza krokiem ze sterownikiem w Windows albo Linuksie (zobacz [pierwsze kroki](/guides/rtl-sdr-getting-started)). Sam odbiornik znaczy mniej, niż mogłoby się wydawać. Dla aplikacji liczy się tuner: R820T, R820T2 albo R828D mają pełną obsługę, R828S z nowego V4L obsługę podstawową, starsze tunery tylko tryb podstawowy.',
      },
      { type: 'h2', text: 'RTL-SDR Blog V3' },
      {
        type: 'p',
        text: 'V3 to dziś odbiornik do kupienia. Ma tuner R820T2 w pełni obsługiwany przez aplikację, TCXO, dzięki któremu częstotliwości zgadzają się bez kalibracji, bias-T 4,5 V do LNA albo anteny aktywnej, gniazdo SMA i metalową obudowę. Fale krótkie poniżej 24 MHz działają przez próbkowanie bezpośrednie, używalne, ale bardziej zaszumione niż przez upconverter. Kup zestaw, jeśli nie masz jeszcze anteny: teleskopowy dipol pokrywa większość VHF i UHF. **V3C** to ten sam odbiornik z gniazdem USB-C.',
      },
      { type: 'products', ids: ['32936334224', '32939551915', '1005009176860935'] },
      { type: 'h2', text: 'RTL-SDR Blog V4L (Lite)' },
      {
        type: 'p',
        text: 'V4L to najnowszy odbiornik RTL-SDR Blog, wydany w 2026 roku, gdy skończyły się V4. Ma tuner Rafael R828S, odmianę R828D z V4 z jednym wejściem RF mniej. Producent zachował wbudowany upconverter KF z V4, układ płytki, TCXO 1 PPM, bias-T 4,5 V z diodą i poprawione zasilanie. Wejście jest rozdzielone na dwa tory, KF i VHF/UHF, a w V4 na trzy, więc filtracja silnych sygnałów jest słabsza, a czułość nieco lepsza. Nie ma filtra wycinającego (notch). Producent nazywa go edycją limitowaną: R828S też nie jest już produkowany, a zapas układów ma wystarczyć na mniej więcej rok.',
      },
      {
        type: 'p',
        text: 'W tej aplikacji V4L działa na razie w podstawowym zakresie. Aplikacja rozpoznaje go jako **Blog V4L · R828S** i stroi od 24 MHz w górę jak każdy obsługiwany odbiornik, ale nie przełącza jeszcze jego upconvertera, więc fal krótkich poniżej 24 MHz na nim nie ma. Pełna obsługa czeka na zgłoszenia od właścicieli. Jeśli dziś zależy ci na falach krótkich w tej aplikacji, robi to V3 przez próbkowanie bezpośrednie. Inne programy SDR potrzebują do V4L zaktualizowanego sterownika; ta aplikacja ma własny i wymaga tylko zwykłego kroku ze sterownikiem.',
      },
      { type: 'products', ids: ['1005005952682051'] },
      { type: 'h2', text: 'Co się stało z V4' },
      {
        type: 'p',
        text: 'RTL-SDR Blog zakończył produkcję V4. Rafael nie wytwarza już tunera R828D, ostatni zapas układów się skończył i według producenta kolejnych V4 nie da się już zbudować. Niektórzy sprzedawcy mogą mieć jeszcze kilka sztuk. Na platformach sprzedażowych jest pełno podróbek V4, najczęściej skopiowana obudowa V4 z klonem V3 w środku, więc „V4” kupuj dziś tylko od sprzedawcy, któremu ufasz. Jeśli masz już oryginalny V4, aplikacja w pełni go obsługuje i sama przełącza jego upconverter na fale krótkie.',
      },
      {
        type: 'p',
        text: 'Niezależnie od wyboru odbiornik działa lepiej metr czy dwa od komputera. Przedłużacz USB, przejściówka OTG do telefonu i ferryty są na [stronie z akcesoriami](/gear/accessories#rtl-sdr-usb), a anteny i filtry mają [własną stronę](/gear/rtl-sdr-antennas).',
      },
    ],
    products: [
      {
        productId: '32936334224',
        sourceUrl: item('32936334224'),
        devices: ['rtl-sdr'],
        label: 'RTL-SDR Blog V3 z zestawem dipolowym',
        description:
          'Oryginalny RTL-SDR Blog V3 (tuner R820T2, TCXO 1 ppm, SMA, bias-T) z uniwersalnym zestawem anten dipolowych. Wszystko, czego potrzebujesz na start na VHF i UHF, w jednym pudełku.',
      },
      {
        productId: '32939551915',
        sourceUrl: item('32939551915'),
        devices: ['rtl-sdr'],
        label: 'RTL-SDR Blog V3 (sam odbiornik)',
        description:
          'Ten sam odbiornik V3 bez anten, gdy masz już antenę z wtykiem SMA albo przejściówkę na niego.',
      },
      {
        productId: '1005009176860935',
        sourceUrl: item('1005009176860935'),
        devices: ['rtl-sdr'],
        label: 'RTL-SDR Blog V3C (USB-C, sam odbiornik)',
        description:
          'V3 z gniazdem USB-C zamiast USB-A. Wygodny z laptopem albo telefonem z USB-C; nadal potrzebujesz kabla USB-C z liniami danych.',
      },
      {
        productId: '1005005952682051',
        sourceUrl: item('1005005952682051'),
        devices: ['rtl-sdr'],
        label: 'RTL-SDR Blog V4L (Lite, R828S, sam odbiornik)',
        description:
          'Najnowszy odbiornik RTL-SDR Blog: tuner R828S, upconverter KF, TCXO 1 PPM, bias-T 4,5 V, SMA, aluminiowa obudowa, bez anten. Producent podaje tę ofertę we własnym ogłoszeniu. W tej aplikacji stroi od 24 MHz; fal krótkich na nim jeszcze nie obsługuje.',
      },
    ],
  },
  {
    slug: 'rtl-sdr-antennas',
    title: 'Anteny i filtry do RTL-SDR',
    description:
      'Anteny do odbiornika RTL-SDR poza dipolem z zestawu: komplet dipolowy, dyskon do słuchania szerokopasmowego, antena 1090 MHz do samolotów oraz filtr zaporowy FM i LNA.',
    category: 'antenna',
    body: [
      {
        type: 'p',
        text: 'Odbiornik RTL-SDR ma 50-omowe wejście SMA, w przeciwieństwie do wysokoimpedancyjnego wejścia na whip w ATS Mini, więc chce porządnych anten zasilanych kablem koncentrycznym. Jedna antena nie zrobi dobrze wszystkiego od fal krótkich po 1,7 GHz. Wybierz według tego, co chcesz słyszeć, i umieść antenę jak najwyżej i jak najdalej od domowej instalacji: przeciętna antena na zewnątrz pobije dobrą stojącą przy monitorze. Na fale krótkie do odbiornika pasują też longwire, pętle i anteny aktywne ze [strony o antenach](/gear/antennas) (szukaj oznaczenia RTL-SDR), a [poradnik o KF](/guides/rtl-sdr-hf-reception) wyjaśnia, jak odbiornik dociera do KF.',
      },
      { type: 'h2', text: 'Zacznij od zestawu dipolowego' },
      {
        type: 'p',
        text: 'Zestaw dipolowy RTL-SDR Blog to komplet teleskopowych i krótkich elementów na małym mocowaniu, z kablem koncentrycznym i uchwytem na przyssawkę. Wysuń każde ramię na mniej więcej ćwierć fali (w centymetrach to około 7100 podzielone przez częstotliwość w MHz), a pokryje radiofonię FM, lotnictwo, VHF i UHF krótkofalarskie oraz PMR. Rozłożony w V i położony poziomo jest przyzwoitą anteną do satelitów pogodowych w okolicy 137 MHz. Dostajesz go w zestawie z V3; kup go osobno, jeśli masz sam odbiornik.',
      },
      { type: 'products', ids: ['4000312002656'] },
      { type: 'h2', text: 'Dyskon na wszystko powyżej 25 MHz' },
      {
        type: 'p',
        text: 'Dyskon słyszy bardzo szeroki zakres bez przestrajania, a tego chcesz od skanera albo przy przeglądaniu wielu pasm. Na żadnej pojedynczej częstotliwości nie jest lepszy od dipola, ale nigdy nie jest od niego daleko. Zamontuj go na zewnątrz i wysoko, a złącze sprawdź w ofercie: dyskony zwykle kończą się gniazdem N albo SO-239, więc potrzebny będzie kabel koncentryczny i przejściówka na SMA męskie.',
      },
      { type: 'products', ids: ['1005006140614746'] },
      { type: 'h2', text: 'Antena 1090 MHz do samolotów' },
      {
        type: 'p',
        text: 'Odpowiedzi ADS-B z samolotów leżą na 1090 MHz, gdzie dipol z zestawu potrzebuje ramion długich tylko na około 7 cm. Mała antena zrobiona na 1090 MHz, na podstawie magnetycznej, przy oknie albo na zewnątrz z widokiem na niebo, mocno zwiększa zasięg dekodera ADS-B.',
      },
      { type: 'products', ids: ['1005008959800162'] },
      { type: 'h2', text: 'Filtry i LNA' },
      {
        type: 'p',
        text: 'Silne stacje radiofoniczne FM potrafią przesterować odbiornik i rozmazać się po widmie, gdy słuchasz czegoś innego; aplikacja pokazuje to plakietką **Przester**. Filtr zaporowy pasma radiofonicznego między anteną a odbiornikiem wycina 88–108 MHz i zostawia resztę. V4 ma wbudowane filtry zaporowe, więc potrzebuje go rzadziej niż V3.',
      },
      {
        type: 'p',
        text: 'LNA (wzmacniacz niskoszumny) pomaga tylko wtedy, gdy długi kabel koncentryczny gubi sygnał, zanim dotrze on do odbiornika. Umieść go przy antenie i zasil z bias-T 4,5 V odbiornika, który aplikacja włącza w panelu Źródło po zapytaniu. W pobliżu silnych nadajników LNA pogarsza przester, więc najpierw spróbuj bez niego.',
      },
      { type: 'products', ids: ['4000312091059', '33011424874'] },
      {
        type: 'note',
        text: 'Nigdy nie włączaj bias-T z anteną, która zwiera prąd stały, jak pasywna pętla, dipol pętlowy albo pionowa antena zwarta do masy: może to uszkodzić odbiornik.',
      },
    ],
    products: [
      {
        productId: '4000312002656',
        sourceUrl: item('4000312002656'),
        devices: ['rtl-sdr'],
        label: 'Uniwersalny zestaw anten dipolowych RTL-SDR Blog',
        description:
          'Oryginalny komplet dipolowy RTL-SDR Blog: elementy teleskopowe i krótkie, mocowanie i kabel koncentryczny. Do ustawienia na FM, lotnictwo, VHF/UHF krótkofalarskie i, jako dipol V, na satelity pogodowe.',
      },
      {
        productId: '1005006140614746',
        sourceUrl: item('1005006140614746'),
        devices: ['rtl-sdr'],
        label: 'Antena dyskonowa SignalPlus D3000',
        description:
          'Szerokopasmowy dyskon opisany jako odbiorczy od 25 do 3000 MHz, sprzedawany z kablem albo bez. Sprawdź złącze w ofercie i zaplanuj przejściówkę na SMA męskie dla odbiornika.',
      },
      {
        productId: '1005008959800162',
        sourceUrl: item('1005008959800162'),
        devices: ['rtl-sdr'],
        label: 'Antena ADS-B 1090 MHz (SMA męskie, podstawa magnetyczna)',
        description:
          'Mała antena dostrojona do 1090 MHz, z wtykiem SMA i podstawą magnetyczną, do dekodera samolotów ADS-B.',
      },
      {
        productId: '4000312091059',
        sourceUrl: item('4000312091059'),
        devices: ['rtl-sdr'],
        label: 'Filtr zaporowy FM RTL-SDR Blog (88–108 MHz)',
        description:
          'Usuwa pasmo radiofonii FM przed odbiornikiem, żeby silne stacje FM przestały go przesterowywać. Wstaw go między kabel anteny a odbiornik.',
      },
      {
        productId: '33011424874',
        sourceUrl: item('33011424874'),
        devices: ['rtl-sdr'],
        label: 'Szerokopasmowy LNA RTL-SDR Blog (V2)',
        description:
          'Szerokopasmowy wzmacniacz niskoszumny zasilany kablem koncentrycznym z bias-T, takiego jak w odbiornikach RTL-SDR Blog. Ma sens na końcu długiego kabla, nie obok silnego nadajnika.',
      },
    ],
  },
];

// Fail the build if a { type:'products', ids:[...] } block references a
// productId that isn't in that entry's `products` array. GearBody silently skips
// unknown ids, so a typo in a 13+-digit id would otherwise vanish without a
// trace; this surfaces it in `yarn build` instead.
for (const entry of GEAR_ITEMS) {
  const known = new Set(entry.products.map((p) => p.productId));
  for (const block of entry.body) {
    if (block.type !== 'products') continue;
    for (const id of block.ids) {
      if (!known.has(id)) {
        throw new Error(
          `gear.js: entry "${entry.slug}" references unknown productId "${id}" in a products block`
        );
      }
    }
  }
}

// Every product says which receiver it is for (`devices`, see
// src/content/devices.js): the cards and the page show those tags, and a page's
// tags are the union of its products' (gearItemDevices).
for (const entry of GEAR_ITEMS) {
  for (const product of entry.products) {
    if (!isValidDeviceList(product.devices)) {
      throw new Error(
        `gear.js: product "${product.productId}" in entry "${entry.slug}" needs a valid devices list`
      );
    }
  }
}

/** Flattened product list (each carries its parent slug) for the sync job. */
export const GEAR_PRODUCTS = GEAR_ITEMS.flatMap((entry) =>
  entry.products.map((product) => ({ ...product, slug: entry.slug }))
);

/** Look up a gear item by its page slug. */
export function getGearItem(slug) {
  return GEAR_ITEMS.find((entry) => entry.slug === slug) || null;
}
