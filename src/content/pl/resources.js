// Curated external resources for the /resources page.
//
// Server-rendered as plain data (no implementation jargon in blurbs; these are
// written for listeners, not developers). Link checks (live/dead, http-only,
// embedding/scraping restrictions) were verified when this list was assembled.
//
// A few entries are intentionally http:// (the upstream site has no working
// HTTPS). Anchor links from this HTTPS page to an http:// page are fine, since
// mixed content only applies to embedded sub-resources, and we never embed these.

export const RESOURCE_SECTIONS = [
  {
    id: 'schedules',
    title: 'Rozkłady nadawania i bazy częstotliwości',
    intro:
      'Dowiedz się, kto nadaje i gdzie. Te listy podpowiedzą ci, jakiej stacji spodziewać się na danej częstotliwości o danej porze.',
    links: [
      {
        title: 'Rozkłady krótkofalowe EiBi',
        url: 'http://www.eibispace.de/',
        cost: 'free',
        blurb:
          'Najpełniejszy darmowy rozkład stacji krótkofalowych, jaki istnieje. Nie musisz pobierać go ręcznie: ta sama lista stacji jest wbudowana w aplikację, w zakładce EiBi.',
      },
      {
        title: 'Globalna baza transmisji HFCC / IBB',
        url: 'https://new.hfcc.org/data/',
        cost: 'free',
        blurb:
          'Oficjalne, koordynowane międzynarodowe rozkłady fal krótkich, zgłaszane przez samych nadawców. To pierwotne źródło, na którym opiera się większość pozostałych list.',
      },
      {
        title: 'Lista Aoki / Nagoya DX Circle',
        url: 'https://www1.s2.starcat.ne.jp/ndxc/',
        cost: 'free',
        blurb:
          'Rozkład obejmujący wyłącznie stacje radiofoniczne — świetny do ustalenia, która dokładnie stacja nadaje na danej częstotliwości o danej porze.',
      },
      {
        title: 'short-wave.info',
        url: 'https://www.short-wave.info/',
        cost: 'free',
        blurb:
          'Szybka graficzna wyszukiwarka: wpisz częstotliwość i od razu zobacz, co prawdopodobnie na niej teraz nadaje — według języka, nadawcy i obszaru docelowego.',
      },
      {
        title: 'Shortwave DB',
        url: 'https://shortwavedb.org/',
        cost: 'free',
        blurb:
          'Przeszukuje cztery bazy naraz (EiBi, Aoki, HFCC i ITU) z luźną tolerancją plus/minus 2.5 kHz — przydatne, gdy sygnał odchodzi od nominalnej częstotliwości.',
      },
      {
        title: 'MWLIST (fale długie i średnie)',
        url: 'https://www.mwlist.org/mwlist_quick_and_easy.php',
        cost: 'freemium',
        blurb:
          'Światowa baza stacji fal długich i średnich — pokrycie pasma AM, którego brakuje listom krótkofalowym. Warto ją mieć do identyfikacji nocnych łowów na MW.',
      },
      {
        title: 'FMLIST (FM / DAB / TV)',
        url: 'https://www.fmlist.org/',
        cost: 'freemium',
        blurb:
          'Światowa baza nadajników FM, DAB i TV. Zidentyfikuj złapaną stację FM po częstotliwości, kodzie RDS, mocy i lokalizacji.',
      },
    ],
  },
  {
    id: 'utility',
    title: 'Sygnały czasu, stacje użytkowe, morskie, lotnicze i radiolatarnie',
    intro:
      'Na pasmach jest znacznie więcej niż nadawcy programów. Te źródła obejmują stacje czasu, radiolatarnie i sygnały użytkowe pomiędzy nimi.',
    links: [
      {
        title: 'Stacje czasu NIST WWV / WWVH',
        url: 'https://tf.nist.gov/stations/iform.html',
        cost: 'free',
        blurb:
          'Amerykańskie stacje wzorca czasu na 2.5, 5, 10, 15 i 20 MHz (WWV także 25). Najłatwiejsze sygnały do znalezienia i wygodny punkt odniesienia do sprawdzenia skali strojenia oraz oceny warunków na pasmach.',
      },
      {
        title: 'Stacja czasu NRC CHU (Kanada)',
        url: 'https://nrc.canada.ca/en/certifications-evaluations-standards/canadas-official-time/nrc-shortwave-station-broadcasts-chu',
        cost: 'free',
        blurb:
          'Kanadyjska krótkofalowa stacja czasu na 3330, 7850 i 14670 kHz. Uwaga: jej nadajnik krótkofalowy zostanie wyłączony 22 czerwca 2026, więc łap ją, póki możesz.',
      },
      {
        title: 'Stacje sygnału czasu (Wikipedia)',
        url: 'https://en.wikipedia.org/wiki/Category:Time_signal_radio_stations',
        cost: 'free',
        blurb:
          'Katalog światowych stacji czasu i częstotliwości wzorcowych: które złapiesz na swoim ATS Mini (RWM, BPM na HF), a które nadają na niskich częstotliwościach (DCF77, MSF, WWVB).',
      },
      {
        title: 'Rozkład HF VOLMET (DX Info Centre)',
        url: 'https://www.dxinfocentre.com/volmet.htm',
        cost: 'free',
        blurb:
          'Nadawane nieprzerwanie automatyczne komunikaty pogody lotniczej, w USB na stałych kanałach HF. To jedna z najprzyjemniejszych rzeczy do złapania, a tabela podaje częstotliwość i okno czasowe każdej stacji.',
      },
      {
        title: 'Baza radiolatarni NDB (classaxe)',
        url: 'https://rxx.classaxe.com/en/rww/signals',
        cost: 'free',
        blurb:
          'Identyfikuj radiolatarnie nadające wolnym Morse’em na falach długich (około 190 do 530 kHz), plus NAVTEX i DGPS — wszystko skonfrontowane z logami tysięcy nasłuchowców.',
      },
      {
        title: 'Społeczność NDB List',
        url: 'https://www.ndblist.info/',
        cost: 'free',
        blurb:
          'Społeczność i podręczniki do pobrania — zaplecze polowań na radiolatarnie długofalowe, w tym comiesięczne skoordynowane akcje nasłuchowe, które dają ci gotową listę celów.',
      },
      {
        title: 'Stacje NAVTEX (Wikipedia)',
        url: 'https://en.wikipedia.org/wiki/List_of_Navtex_stations',
        cost: 'free',
        blurb:
          'Która stacja bezpieczeństwa morskiego nadaje w twoim oknie czasowym na 518 kHz. To nadawana według stałego rozkładu, dekodowalna transmisja danych LF/MF z ostrzeżeniami pogodowymi i nawigacyjnymi.',
      },
      {
        title: 'Priyom.org (stacje numeryczne)',
        url: 'https://priyom.org/',
        cost: 'free',
        blurb:
          'Główne kompendium stacji numerycznych i wojskowych sygnałów HF (w tym rosyjskiego „Buzzera”), z rozkładem na żywo w UTC, by dostroić się o właściwej minucie.',
      },
      {
        title: 'UDXF — Utility DXers Forum',
        url: 'https://www.udxf.nl/',
        cost: 'free',
        blurb:
          'Centrum monitoringu stacji użytkowych HF: sygnałów morskich, lotniczych i wojskowych, które wypełniają widmo między pasmami radiofonicznymi.',
      },
    ],
  },
  {
    id: 'propagation',
    title: 'Propagacja i pogoda kosmiczna',
    intro:
      'Wbudowany w aplikację panel propagacji już podsumowuje warunki słoneczne; te źródła wchodzą głębiej w to, które pasma są otwarte i dlaczego.',
    links: [
      {
        title: 'NOAA SWPC — Space Weather Enthusiasts Dashboard',
        url: 'https://www.swpc.noaa.gov/communities/space-weather-enthusiasts-dashboard',
        cost: 'free',
        blurb:
          'Autorytatywne centrum pogody kosmicznej. Rzut oka wystarczy, by sprawdzić, czy blackout radiowy albo burza geomagnetyczna psuje pasma, zanim obwinisz radio.',
      },
      {
        title: 'NOAA SWPC — Radio Communications (D-RAP)',
        url: 'https://www.swpc.noaa.gov/communities/radio-communications',
        cost: 'free',
        blurb:
          'Skupiona na HF mapa pokazująca, gdzie sygnały są w tej chwili pochłaniane. Wyjaśnia nagłe dzienne zaniki podczas rozbłysku słonecznego.',
      },
      {
        title: 'prop.kc2g.com — mapy MUF na żywo',
        url: 'https://prop.kc2g.com/',
        cost: 'free',
        blurb:
          'Mapy maksymalnej częstotliwości użytecznej (MUF) w czasie rzeczywistym, budowane z rzeczywistych pomiarów jonosond. To prawdopodobnie najbardziej użyteczna mapa typu „które pasmo jest otwarte?”.',
      },
      {
        title: 'VOACAP Online',
        url: 'https://www.voacap.com/',
        cost: 'free',
        blurb:
          'Przewiduje — dla konkretnego nadawcy i twojej lokalizacji — które godziny i pasma dają największą szansę odbioru. Edycja SWL jest stworzona z myślą o nasłuchowcach.',
      },
      {
        title: 'DXMAPS',
        url: 'https://www.dxmaps.com/',
        cost: 'free',
        blurb:
          'Mapy na żywo tego, co faktycznie jest teraz słyszane, w tym otwarcia Sporadic-E i szarej linii (greyline), za którymi warto gonić.',
      },
      {
        title: 'Biuletyn tekstowy NOAA WWV',
        url: 'https://www.swpc.noaa.gov/products/geophysical-alert-wwv-text',
        cost: 'free',
        blurb:
          'Zwięzłe liczby: strumień słoneczny i indeksy A/K, aktualizowane co trzy godziny. Pięciosekundowy test oczekiwań wobec pasm: wysoki strumień plus niskie K oznacza dobre fale krótkie.',
      },
      {
        title: 'SpaceWeatherLive',
        url: 'https://www.spaceweatherlive.com/',
        cost: 'freemium',
        blurb:
          'Dla zaawansowanych: dopracowany panel czasu rzeczywistego z powiadomieniami push o rozbłyskach i burzach, dzięki którym wiesz od razu, gdy warunki na HF są zagrożone.',
      },
      {
        title: 'SWS / BOM Australia — mapa jonosfery',
        url: 'https://www.sws.bom.gov.au/HF_Systems/6/5',
        cost: 'free',
        blurb:
          'Dla zaawansowanych: niezależna, rządowej klasy mapa jonosferyczna z mocnym pokryciem obszarów półkuli południowej i Pacyfiku, które narzędzia amerykańskie i europejskie pokrywają słabiej.',
      },
      {
        title: 'HamDXMap (F5UII)',
        url: 'https://dxmap.f5uii.net/',
        cost: 'free',
        blurb:
          'Dla zaawansowanych: jeden ekran łączący MUF, szarą linię, zorzę, indeksy słoneczne i spoty na żywo, z linkami prosto do odbiorników online.',
      },
      {
        title: 'DR2W — mapy zasięgów HF',
        url: 'https://dr2w.de/',
        cost: 'free',
        blurb:
          'Dla zaawansowanych: mapy wysokiej rozdzielczości pokazujące oczekiwaną jakość sygnału według pasma i godziny — więcej niż proste „otwarte czy zamknięte”.',
      },
    ],
  },
  {
    id: 'sdr',
    title: 'Odbiorniki SDR online i społeczności DX',
    intro:
      'Porównaj swój ATS Mini ze zdalnymi odbiornikami, identyfikuj tajemnicze sygnały i znajdź drogę do społeczności tego hobby.',
    links: [
      {
        title: 'WebSDR.org',
        url: 'http://websdr.org/',
        cost: 'free',
        blurb:
          'Katalog publicznych odbiorników z całego świata, strojonych z przeglądarki. Porównaj swój ATS Mini z topową zdalną anteną albo sięgnij po pasma i regiony niedostępne z twojej lokalizacji.',
      },
      {
        title: 'Lista publicznych odbiorników KiwiSDR',
        url: 'http://kiwisdr.com/public/',
        cost: 'free',
        blurb:
          'Duża globalna sieć szerokopasmowych odbiorników HF, które dostrajasz w przeglądarce. Świetna do rozpoznania warunków przed strojeniem albo do potwierdzenia słabego sygnału.',
      },
      {
        title: 'Mapa odbiorników SDR (linkfanel)',
        url: 'http://rx.linkfanel.net/',
        cost: 'free',
        blurb:
          'Interaktywna mapa odbiorników KiwiSDR z rankingiem stosunku sygnału do szumu, dzięki której wybierzesz najlepiej działającą lokalizację blisko docelowego nadawcy.',
      },
      {
        title: 'Mapa odbiorników SDR (rx-tx.info)',
        url: 'https://rx-tx.info/map-sdr-points',
        cost: 'free',
        blurb:
          'Zbiorcza mapa odbiorników WebSDR, KiwiSDR i OpenWebRX w jednym miejscu — przydatna do znalezienia odbiornika obejmującego konkretne niszowe pasmo.',
      },
      {
        title: 'Signal Identification Wiki (SigID)',
        url: 'https://www.sigidwiki.com/wiki/Signal_Identification_Guide',
        cost: 'free',
        blurb:
          'Punkt odniesienia typu „co to za sygnał?”. Dopasuj dziwny brzęk, świergot albo paczkę danych po dźwięku i wodospadzie, by dowiedzieć się, czym dokładnie jest.',
      },
      {
        title: 'Klaster DX DXHeat',
        url: 'https://dxheat.com/dxc/',
        cost: 'free',
        blurb:
          'Klaster DX na żywo pokazujący, które stacje są w eterze i gdzie, z filtrami pasm i mapą aktywności. Dostrajaj się od razu do aktywnych sygnałów SSB/CW.',
      },
      {
        title: 'DX Summit',
        url: 'http://www.dxsummit.fi/',
        cost: 'free',
        blurb:
          'Jeden z najdłużej działających webowych klastrów DX — niezawodne drugie źródło do potwierdzania otwarć pasm w czasie rzeczywistym.',
      },
      {
        title: 'The SWLing Post',
        url: 'https://swling.com/blog/',
        cost: 'free',
        blurb:
          'Czołowy blog o nasłuchu fal krótkich: recenzje odbiorników, porady antenowe, wieści DX i przewodniki „czego posłuchać” — dokładnie dla tych odbiorców, którzy kupują ATS Mini.',
      },
      {
        title: 'RTL-SDR Blog',
        url: 'https://www.rtl-sdr.com/',
        cost: 'free',
        blurb:
          'Nowości ze świata SDR i poradniki dekodowania — dobry sposób, by nauczyć się rozpoznawać i dekodować sygnały cyfrowe i użytkowe znalezione na pasmach.',
      },
      {
        title: 'Firmware ATS Mini — Discussions',
        url: 'https://github.com/esp32-si4732/ats-mini/discussions',
        cost: 'free',
        blurb:
          'Najbardziej bezpośrednio powiązana społeczność: aktualizacje firmware, modyfikacje sprzętowe i rozwiązywanie problemów, prosto od ludzi, którzy piszą firmware działający w twoim radiu.',
      },
      {
        title: 'Awesome ATS Mini (lista projektów)',
        url: 'https://github.com/esp32-si4732/awesome-ats-mini',
        cost: 'free',
        blurb:
          'Lista forków i innych projektów dla ATS Mini, prowadzona przez twórców firmware, z krótkim opisem, co każdy z nich dodaje i jakiego sprzętu wymaga. Dobry początek, jeśli myślisz o innym firmware.',
      },
      {
        title: 'r/ATSminiRadio (Reddit)',
        url: 'https://www.reddit.com/r/ATSminiRadio/',
        cost: 'free',
        blurb:
          'Subreddit właścicieli ATS Mini: pytania, przeróbki, nowości o firmware i odbiory na tym samym radiu, które masz.',
      },
      {
        title: 'r/shortwave (Reddit)',
        url: 'https://www.reddit.com/r/shortwave/',
        cost: 'free',
        blurb:
          'Duża, przyjazna początkującym społeczność: raporty odbioru, wątki „pomóżcie mi to zidentyfikować” oraz porady antenowe i nasłuchowe.',
      },
    ],
  },
  {
    id: 'rtl-sdr',
    title: 'RTL-SDR: konfiguracja, instrukcje i formaty plików',
    intro:
      'Do trybu RTL-SDR: instrukcje producenta odbiorników, narzędzie do sterownika w Windows i format, w którym aplikacja nagrywa IQ.',
    links: [
      {
        title: 'RTL-SDR Blog — szybki start',
        url: 'https://www.rtl-sdr.com/rtl-sdr-quick-start-guide/',
        cost: 'free',
        blurb:
          'Instrukcja producenta krok po kroku: jakie anteny wypróbować, pierwszy sygnał i ustawienie wzmocnienia. Kroki z oprogramowaniem dotyczą programów na komputer, takich jak SDR#; w tej aplikacji odbiornik działa zamiast tego w przeglądarce.',
      },
      {
        title: 'RTL-SDR Blog V4 — instrukcja',
        url: 'https://www.rtl-sdr.com/V4/',
        cost: 'free',
        blurb:
          'Jak V4 odbiera fale krótkie bez próbkowania bezpośredniego, co może zasilać jego bias-T i jakich sterowników potrzebuje w innych programach. V4 nie jest już produkowany, ale wiele egzemplarzy jest w użyciu.',
      },
      {
        title: 'RTL-SDR Blog V4L (Lite) — instrukcja',
        url: 'https://www.rtl-sdr.com/v4l/',
        cost: 'free',
        blurb:
          'Instrukcja producenta do V4L z tunerem R828S, razem z zaktualizowanymi sterownikami, których potrzebują inne programy. W tej aplikacji V4L ma na razie obsługę podstawową.',
      },
      {
        title: 'Zadig (narzędzie do sterowników USB w Windows)',
        url: 'https://zadig.akeo.ie/',
        cost: 'free',
        blurb:
          'Narzędzie, które w Windows zamienia sterownik tunera TV odbiornika na WinUSB. To jedyny krok, którego przeglądarka potrzebuje, żeby otworzyć odbiornik.',
      },
      {
        title: 'Specyfikacja SigMF',
        url: 'https://sigmf.org/',
        cost: 'free',
        blurb:
          'Otwarty format nagranych sygnałów radiowych: próbki IQ i mały plik opisujący, jak je nagrano. Aplikacja nagrywa IQ jako SigMF i otwiera pliki SigMF z innych programów.',
      },
    ],
  },
  {
    id: 'learning',
    title: 'Bandplany, emisje i nauka',
    intro:
      'Wiedz, jakiej emisji spodziewać się w którym miejscu, dekoduj to, co słyszysz, i zgłębiaj teorię.',
    links: [
      {
        title: 'Bandplany IARU Region 1',
        url: 'https://www.iaru-r1.org/on-the-air/band-plans/',
        cost: 'free',
        blurb:
          'Jakiej emisji spodziewać się na danej częstotliwości w całym HF i VHF. Właściwy punkt odniesienia dla Europy, Afryki i Bliskiego Wschodu.',
      },
      {
        title: 'Bandplan i wykresy ARRL (USA)',
        url: 'https://www.arrl.org/graphical-frequency-allocations',
        cost: 'free',
        blurb:
          'Amerykański odpowiednik dla Regionu 2: czytelne, gotowe do druku wykresy przydziałów pasm i podpasm.',
      },
      {
        title: 'Pierwsze kroki w nasłuchu fal krótkich',
        url: 'https://swling.com/FindingStations.htm',
        cost: 'free',
        blurb:
          'Przejrzysty przewodnik dla początkujących: kHz kontra MHz, czas UTC oraz jak znajdować stacje i rozkłady. Warto przeczytać przed sięgnięciem po materiały techniczne.',
      },
      {
        title: 'fldigi (W1HKJ)',
        url: 'https://www.w1hkj.org/',
        cost: 'free',
        blurb:
          'Darmowe oprogramowanie zamieniające dźwięk z radia w zdekodowany tekst (RTTY, PSK, CW i inne), z przeglądem tego, jak każda emisja cyfrowa wygląda i brzmi.',
      },
      {
        title: 'WSJT-X (FT8, WSPR)',
        url: 'https://wsjt.sourceforge.io/wsjtx.html',
        cost: 'free',
        blurb:
          'Dekoduj emisje słabosygnałowe, takie jak FT8 i WSPR. Zwłaszcza WSPR to znakomity, obiektywny sposób, by z małego odbiornika zobaczyć, które pasma są otwarte.',
      },
      {
        title: 'multimon-ng',
        url: 'https://github.com/EliasOenal/multimon-ng',
        cost: 'free',
        blurb:
          'Lekki, działający z wiersza poleceń dekoder sygnałów pagerowych (POCSAG/FLEX), AFSK i Morse’a, pobieranych z wyjścia audio radia.',
      },
      {
        title: 'Digital Radio Mondiale (DRM)',
        url: 'https://www.drm.org/',
        cost: 'free',
        blurb:
          'Wyjaśnia cyfrowe transmisje krótkofalowe, które usłyszysz jako charakterystyczny „szum”. Fabryczny ATS Mini nie dekoduje DRM, ale znajomość tego sygnału pomaga go zidentyfikować.',
      },
      {
        title: 'Ham Radio School',
        url: 'https://www.hamradioschool.com/',
        cost: 'freemium',
        blurb:
          'Uporządkowana teoria emisji, propagacji i anten, z darmowymi quizami — na moment, gdy zechcesz wejść głębiej albo kiedyś zdobyć licencję krótkofalarską.',
      },
    ],
  },
];
