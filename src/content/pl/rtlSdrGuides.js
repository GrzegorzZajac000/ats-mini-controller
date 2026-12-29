// Poradniki RTL-SDR, dołączane do GUIDE_ARTICLES w ./guide.js (ten sam kształt
// artykułu i znaczniki; zob. komentarz na początku guide.js). Osobny moduł tylko
// po to, żeby guide.js dało się czytać. Fakty odpowiadają temu, co faktycznie
// robi tryb RTL-SDR aplikacji (src/sdr, src/features/sdr i komunikaty Sdr*):
// bez rtl_tcp i źródła sieciowego, bez dekodowania głosu, bez deszyfrowania.
// W polskim tekście urządzenie to zawsze „odbiornik”, nigdy „stick”.

export const RTL_SDR_ARTICLES = [
  {
    slug: 'rtl-sdr-getting-started',
    title: 'Pierwsze kroki z RTL-SDR w przeglądarce',
    description:
      'Używaj odbiornika RTL-SDR na USB prosto z Chrome, Edge albo Opery: krok ze sterownikiem w Windows, Linuksie, macOS, Androidzie i ChromeOS, parowanie odbiornika i pierwsza stacja.',
    section: 'connection',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'Sterowniki dla każdego systemu (Zadig w Windows, blokada DVB w Linuksie), parowanie odbiornika przez WebUSB, ponowne połączenie po odłączeniu i pierwsza stacja.',
    gear: [
      {
        gearSlug: 'rtl-sdr-receivers',
        productId: '32936334224',
        blurb:
          'Zestaw RTL-SDR Blog V3 ma w pudełku dipol, więc możesz przejść ten poradnik w dniu dostawy.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005007261005244',
        blurb:
          'Na telefonie z Androidem odbiornik potrzebuje przejściówki OTG z USB-C na USB-A.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'ATS Mini Controller ma drugi tryb, dla odbiorników RTL-SDR: tanich odbiorników USB zbudowanych na układzie Realtek RTL2832U. Przeglądarka rozmawia z odbiornikiem przez **WebUSB**, więc nie trzeba niczego instalować. Próbki przychodzą przez USB i są demodulowane w karcie przeglądarki, a nic z sygnału nie opuszcza twojego komputera. W aplikacji ten tryb ma oznaczenie **Eksperymentalne**, więc licz się z niedoróbkami.',
      },
      {
        type: 'p',
        text: 'Co dostajesz: widmo i wodospad, do sześciu VFO słuchających naraz w przechwytywanym paśmie, nagrywanie dźwięku i IQ, skaner, zakładki, rozkład EiBi i zestaw dekoderów. Czego nie dostajesz: źródła rtl_tcp ani sieciowego, nadawania ani niczego poza kartą przeglądarki. [Przegląd trybu RTL-SDR](/rtl-sdr) zbiera to wszystko na jednej stronie.',
      },
      { type: 'h2', text: 'Czego potrzebujesz' },
      {
        type: 'ul',
        items: [
          'Odbiornika RTL2832U z tunerem **R820T, R820T2 albo R828D**: RTL-SDR Blog V3 i V4, odbiorniki Nooelec NESDR i większość tych bez marki. Odbiorniki z tunerem E4000, FC0012, FC0013 albo FC2580 otwierają się w trybie podstawowym: widzisz widmo i możesz nagrywać, ale aplikacja nie stroi ani nie ustawia wzmocnienia. RTL-SDR Blog V4L (tuner R828S) ma na razie podstawowe wsparcie: stroi od 24 MHz w górę, ale fal krótkich na nim jeszcze nie odbierzesz. Zobacz [wybór odbiornika](/guides/rtl-sdr-choosing-stick-antennas).',
          'Anteny w gnieździe SMA odbiornika. Na początek wystarczy teleskopowy dipol z zestawu.',
          '**Chrome, Edge albo Opery** na komputerze lub **Chrome na Androidzie**. Safari i Firefox nie mają WebUSB, podobnie jak każda przeglądarka na iPhonie i iPadzie. Plik IQ możesz tam jednak otworzyć (zobacz [nagrywanie i pliki IQ](/guides/rtl-sdr-recording-iq-files)).',
          'Wolnego portu USB. Port USB 2.0 wystarczy, ale musi to być prawdziwy port high-speed: wolne koncentratory i izolatory USB nie przeniosą strumienia próbek.',
        ],
      },
      { type: 'h2', text: 'Przełącz aplikację na RTL-SDR' },
      {
        type: 'p',
        text: 'Otwórz menu **Urządzenie** w nagłówku i wybierz **RTL-SDR**. Strona kontrolera pokazuje teraz kartę połączenia RTL-SDR zamiast tej dla ATS Mini. Każde urządzenie zachowuje swoje ustawienia i w każdej chwili możesz wrócić; w jednej karcie połączone może być tylko jedno z nich. Co się przy tym zmienia, opisuje [przełączanie między ATS Mini a RTL-SDR](/guides/switching-ats-mini-rtl-sdr).',
      },
      { type: 'h2', text: 'Sterownik w każdym systemie' },
      {
        type: 'p',
        text: 'Przeglądarka musi otworzyć odbiornik jako zwykłe urządzenie USB. W niektórych systemach wcześniej przejmuje go inny sterownik. Karta połączenia pokazuje kroki dla wykrytego systemu; tutaj masz je wszystkie w jednym miejscu.',
      },
      {
        type: 'dl',
        items: [
          {
            term: 'Windows',
            desc: 'Windows instaluje dla odbiornika sterownik tunera TV, a przez niego przeglądarka go nie otworzy. Zamień go na **WinUSB** programem [Zadig](https://zadig.akeo.ie/): podłącz odbiornik, uruchom Zadig, wybierz **Options → List All Devices**, wskaż **Bulk-In, Interface (Interface 0)** (może się nazywać **RTL2838UHIDIR**), nigdy Interface 1, i sprawdź, czy obok widnieje USB ID **0BDA 2838** albo **0BDA 2832**. Upewnij się, że po prawej stronie widnieje **WinUSB**, i naciśnij **Replace Driver** (albo **Install Driver**). Potem odłącz odbiornik i podłącz go ponownie. SDR# i SDR++ używają tego samego sterownika, więc dalej działają, ale odbiornik może naraz otworzyć tylko jeden program: zamknij je, zanim połączysz się tutaj. Uważnie wybierz pozycję: podmiana sterownika klawiatury albo innego urządzenia przez pomyłkę to jedyny sposób, żeby ten krok stał się bolesny.',
          },
          {
            term: 'Linux',
            desc: 'Sterownik DVB jądra przejmuje odbiornik jako tuner TV. Zablokuj go poleceniem `echo \'blacklist dvb_usb_rtl28xxu\' | sudo tee /etc/modprobe.d/rtl-sdr.conf`, a potem raz wyładuj przez `sudo modprobe -r dvb_usb_rtl28xxu` (albo uruchom komputer ponownie). Twój użytkownik potrzebuje też dostępu do urządzenia: wpisz `SUBSYSTEM=="usb", ATTRS{idVendor}=="0bda", ATTRS{idProduct}=="2838", MODE="0660", TAG+="uaccess"` do pliku, na przykład `/etc/udev/rules.d/20-rtlsdr.rules`, uruchom `sudo udevadm control --reload-rules` i podłącz odbiornik ponownie. Karta połączenia ma przyciski kopiowania obu linii.',
          },
          {
            term: 'macOS',
            desc: 'Nic do instalowania. Otwórz stronę w Chrome, Edge albo Operze, podłącz odbiornik i wybierz go. Jeśli GQRX albo SDR++ ma już otwarty odbiornik, najpierw zamknij ten program: naraz może go używać tylko jeden.',
          },
          {
            term: 'Android',
            desc: 'Podłącz odbiornik przez przejściówkę USB OTG (w większości telefonów z USB-C na USB-A), otwórz stronę w Chrome i wybierz odbiornik. Jeśli ciągle się rozłącza, telefon nie daje wystarczająco dużo prądu: zasil odbiornik przez koncentrator USB z własnym zasilaniem.',
          },
          {
            term: 'ChromeOS',
            desc: 'Nic do instalowania. Otwórz stronę w Chrome, podłącz odbiornik i wybierz go.',
          },
        ],
      },
      { type: 'h2', text: 'Parowanie i połączenie' },
      {
        type: 'ol',
        items: [
          'Na karcie połączenia naciśnij **Wybierz odbiornik**.',
          'Przeglądarka otworzy swoje okno USB. Wskaż odbiornik (zwykle widnieje jako **RTL2838UHIDIR** albo **Blog V4**) i naciśnij **Połącz**.',
          'Strumień startuje z próbkowaniem **1,8 MS/s**, z którym większość odbiorników radzi sobie bez gubienia danych. Zmienisz je później w panelu **Źródło**.',
        ],
      },
      {
        type: 'p',
        text: 'Przeglądarka zapamiętuje zgodę. Następnym razem karta pokaże odbiornik w sekcji **Odbiorniki, których może używać ta przeglądarka**, z osobnym przyciskiem **Połącz** dla każdego podłączonego. Odłączone też są na liście, więc widzisz, co sparowałeś wcześniej.',
      },
      { type: 'h2', text: 'Gdy odbiornik się rozłączy' },
      {
        type: 'p',
        text: 'Luźny kabel, koncentrator, któremu brakuje prądu, albo cofnięta zgoda przerywają strumień. Obszar roboczy zostaje taki, jaki był, pasek stanu pokazuje **Brak strumienia**, a komunikat podaje, kiedy to się stało. Ustawienia i zakładki zostają, a trwające nagranie jest zapisane do tej chwili. Podłącz odbiornik z powrotem i naciśnij **Połącz ponownie** w komunikacie albo w menu połączenia po lewej stronie paska stanu. Aplikacja szuka tego samego odbiornika i otwiera go w tym samym trybie. Nigdy nie łączy się sama, a gdy nie umie odróżnić dwóch identycznych odbiorników, otwiera okno USB przeglądarki, żebyś wskazał właściwy.',
      },
      { type: 'h2', text: 'Nie masz odbiornika pod ręką: otwórz plik IQ' },
      {
        type: 'p',
        text: 'Karta połączenia ma też przycisk **Otwórz plik IQ**. Odtwarza nagranie (WAV, RF64, SigMF albo surowe IQ) w tym samym obszarze roboczym, z widmem i VFO; stroić możesz tylko w paśmie, które plik obejmuje. Nie potrzebuje WebUSB, więc w ten sposób skorzystasz z trybu także na iPhonie i iPadzie oraz w Safari i Firefoksie. Plik jest czytany w przeglądarce i nigdzie nie trafia. Zobacz [nagrywanie i pliki IQ](/guides/rtl-sdr-recording-iq-files).',
      },
      { type: 'h2', text: 'Twoja pierwsza stacja' },
      {
        type: 'p',
        text: 'Najprostszy test to stacja radiowa FM. Kliknij odczyt częstotliwości, wpisz na przykład `98.8M` i naciśnij Enter, a potem wybierz tryb **WFM** (to samo robi klawisz **W**). Stacja pojawi się na widmie jako szeroki blok. Jeśli nic nie słychać, sprawdź głośność na pasku wyjścia i czy VFO nie jest wyciszone. Jeśli widmo jest płaskie, sprawdź antenę.',
      },
      {
        type: 'p',
        text: 'Dalej [poradnik o obszarze roboczym](/guides/rtl-sdr-workspace-spectrum-vfos) objaśnia widmo, VFO i squelch, [poradnik o pasku stanu](/guides/rtl-sdr-status-strip) to, co mówi pasek pod nagłówkiem, a [skróty klawiszowe](/guides/rtl-sdr-keyboard-shortcuts), jak obsłużyć wszystko z klawiatury. Kiedy odbiornik sprawia kłopoty, zajrzyj do [rozwiązywania problemów](/guides/rtl-sdr-troubleshooting).',
      },
      {
        type: 'note',
        text: 'Strumień wymaga otwartej karty. Możesz czytać te poradniki w trakcie słuchania: gdy odbiornik nadaje strumień, strony z treścią dostają z boku mały panel radia (na telefonie wąski pasek) z częstotliwością, trybem i głośnością.',
      },
    ],
    faqs: [
      {
        q: 'Czy muszę instalować program SDR?',
        a: 'Nie. Przeglądarka otwiera odbiornik przez WebUSB i całe przetwarzanie robi w karcie. W Windows raz instalujesz sterownik WinUSB Zadigiem, w Linuksie raz blokujesz sterownik DVB jądra. macOS, Android i ChromeOS nie potrzebują niczego.',
      },
      {
        q: 'Czy Zadig zepsuje SDR# albo SDR++?',
        a: 'Nie. Używają tego samego sterownika WinUSB, więc po zmianie dalej działają.',
      },
      {
        q: 'Czy to działa na iPhonie?',
        a: 'Nie z odbiornikiem USB: Safari na iPhonie i iPadzie nie ma WebUSB. Możesz za to otworzyć nagranie IQ zrobione gdzie indziej i go posłuchać.',
      },
      {
        q: 'Czy mogę połączyć się ze zdalnym odbiornikiem przez rtl_tcp?',
        a: 'Nie. Aplikacja otwiera tylko odbiornik podłączony do urządzenia, którego używasz, albo plik IQ.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-status-strip',
    title: 'Pasek stanu RTL-SDR: co oznacza każde pole',
    description:
      'Co pokazuje pasek pod nagłówkiem w trybie RTL-SDR: odbiornik, częstotliwość i tryb, próbkowanie, wzmocnienie i PPM, stan strumienia z „Zmniejsz do”, plakietkę Przester, REC i Narzędzia radia.',
    section: 'connection',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'Menu połączenia, RATE, GAIN i PPM, Strumień OK albo Gubienie próbek, Przester, REC i Narzędzia radia, pole po polu.',
    body: [
      {
        type: 'p',
        text: 'Gdy odbiornik RTL-SDR jest połączony, pod nagłówkiem strony odbiornika biegnie pasek stanu. Robi to, co dla ATS Mini robi [panel statusu](/guides/reading-the-status-panel), ale mniej mówi o sygnale, a więcej o połączeniu: czy odbiornik jest, czy dochodzi każda próbka, czy wejście się przesterowuje. Poziom sygnału każdego VFO jest w pasku VFO, nie tutaj. Pasek odświeża się po cichu; ogłasza tylko start i zapis nagrania oraz ostrzeżenie o gubionych próbkach.',
      },
      { type: 'h2', text: 'Od lewej do prawej' },
      {
        type: 'dl',
        items: [
          { term: 'Menu połączenia', desc: 'Kropka i **USB**, gdy odbiornik nadaje strumień. Nazwa odbiornika jest w etykiecie przycisku i w informacjach o urządzeniu. Naciśnij go, żeby otworzyć **Info o urządzeniu** albo **Rozłącz**. Gdy odbiornik się rozłączy, przycisk mówi **Rozłączono** i proponuje **Połącz ponownie** oraz **Zamknij odbiornik**. Przy odtwarzaniu pliku IQ pokazuje nazwę pliku oraz **Informacje o pliku**, **Otwórz inny plik** i **Zamknij plik**.' },
          { term: 'Częstotliwość i tryb', desc: 'Częstotliwość aktywnego VFO w grupach cyfr jak na radiu (145.500.000 MHz) i jego tryb.' },
          { term: 'RATE', desc: 'Częstotliwość próbkowania, czyli zarazem szerokość wycinka, który odbiornik przechwytuje. Nowy odbiornik startuje z 1,8 MS/s.' },
          { term: 'GAIN', desc: '**AGC**, gdy wzmocnienie jest na Auto, a w trybie ręcznym jego wartość w dB.' },
          { term: 'PPM', desc: 'Korekta częstotliwości ustawiona w panelu Źródło. Źródło bez korekty, na przykład plik IQ, nie pokazuje PPM (ani GAIN).' },
          { term: 'Stan strumienia', desc: '**Strumień OK**, **Gubienie próbek** albo **Brak strumienia**. Na komputerze obok jest mała linia z licznikiem strat: „0 utraconych”, gdy wszystko gra, a przy gubieniu odsetek strat i liczba próbek na sekundę. Przy odtwarzaniu pliku zamiast tego widać **Odtwarzanie**, **Wstrzymano** albo **Koniec**.' },
          { term: 'Zmniejsz do …', desc: 'Pojawia się obok **Gubienie próbek**, dopóki straty trwają. Jedno naciśnięcie ustawia podaną, niższą częstotliwość próbkowania.' },
          { term: 'Przester', desc: 'Plakietka widoczna, gdy przetwornik odbiornika obcina sygnał. Naciśnij ją, żeby zobaczyć, co zrobić.' },
          { term: 'REC', desc: 'Widoczne podczas nagrywania, z czasem od jego początku.' },
          { term: 'Głośność', desc: 'Głośność ogólna całego odbiornika, z przyciskiem wyciszenia. Każde VFO ma też własne wyciszenie w pasku VFO.' },
          { term: 'Dziennik nasłuchu, Narzędzia radia, UTC', desc: 'Zapisane odbiory, menu narzędzi i czas UTC.' },
        ],
      },
      { type: 'h2', text: 'Gdy strumień gubi próbki' },
      {
        type: 'p',
        text: 'Aplikacja liczy próbki, które przychodzą, i porównuje je z tym, ile obiecuje częstotliwość próbkowania. Gdy przez dwie sekundy dociera mniej niż 97 %, dane giną gdzieś między odbiornikiem a kartą przeglądarki i pasek przełącza się na **Gubienie próbek**. Słychać to jako zacinanie się dźwięku, a na wodospadzie widać przerwy. Raz na strumień i częstotliwość próbkowania pojawia się komunikat „Odbiornik gubi próbki przy …” z przyciskiem **Użyj …**, a pasek trzyma przycisk **Zmniejsz do …**, dopóki straty trwają. Powyżej 1,8 MS/s oba proponują 1,8 MS/s, z którymi radzi sobie większość odbiorników; przy 1,8 MS/s i niżej proponują następną niższą wartość. Ceną jest węższe przechwytywanie.',
      },
      {
        type: 'p',
        text: 'Jeśli niższe próbkowanie nie pomaga, przyjrzyj się drodze USB: koncentratorowi, długiemu pasywnemu przedłużaczowi, izolatorowi USB albo zajętemu komputerowi. [Rozwiązywanie problemów](/guides/rtl-sdr-troubleshooting) omawia je po kolei, a **Informacje o urządzeniu i test USB** w Narzędziach radia mierzą, jakie częstotliwości próbkowania naprawdę wytrzymuje twój odbiornik i port.',
      },
      { type: 'h2', text: 'Plakietka Przester' },
      {
        type: 'p',
        text: 'Gdy więcej niż około pół procenta próbek dobija do granic przetwornika, pasek pokazuje **Przester** z podpowiedzią „zmniejsz wzmocnienie”. Plakietka znika, gdy obcinanie przez chwilę utrzymuje się poniżej jednej dziesiątej procenta. Naciśnij ją, a zobaczysz krótkie wyjaśnienie i przycisk **Ustawienia wzmocnienia…**, który otwiera panel Źródło. Zmniejsz wzmocnienie albo ustaw je na Auto. Jeśli przester ciągle wywołuje jeden silny nadajnik albo radiofonia FM, filtr przed odbiornikiem zdziała więcej niż jakiekolwiek ustawienie; więcej o wzmocnieniu znajdziesz w [poradniku o obszarze roboczym](/guides/rtl-sdr-workspace-spectrum-vfos).',
      },
      { type: 'h2', text: 'REC i zapisywanie' },
      {
        type: 'p',
        text: 'Podczas każdego nagrania, także zaplanowanego, pasek pokazuje **REC** i licznik czasu. Po zatrzymaniu widać **zapisywanie…**, dopóki plik nie będzie gotowy. Start i zapis są ogłaszane po jednym razie. Co się nagrywa i dokąd trafia, opisuje [nagrywanie i pliki IQ](/guides/rtl-sdr-recording-iq-files).',
      },
      { type: 'h2', text: 'Narzędzia radia' },
      {
        type: 'p',
        text: 'Menu **Narzędzia radia** na prawym końcu paska ma pozycje **Skaner**, **Dekodery**, **Skalibruj częstotliwość** (gdy źródło da się skorygować), **Informacje o urządzeniu i test USB**, **Preferencje** (odtwarzanie w tle, ekran bez wygaszania) i **Skróty klawiszowe**. Poniżej 1280 px trafia tu też **Dziennik nasłuchu**. Pozycje, które wymagają strumienia z odbiornika, do tego czasu mówią „Najpierw połącz odbiornik”.',
      },
      { type: 'h2', text: 'Na tablecie i telefonie' },
      {
        type: 'p',
        text: 'Na węższych ekranach część pól znika. Tablet zostawia menu połączenia, częstotliwość, RATE i stan strumienia, chowa GAIN i PPM, a dodaje przycisk panelu bocznego. Na telefonie pasek nie ma żadnych przycisków: częstotliwość, RATE, kropka stanu strumienia (ze słowem, gdy coś jest nie tak), plakietka Przester i REC. Narzędzia radia, informacje o urządzeniu i dziennik nasłuchu są tam w arkuszu **Więcej**, głośność w widoku Radio, a niższe próbkowanie proponuje tylko komunikat.',
      },
      {
        type: 'p',
        text: 'Jak w ogóle połączyć odbiornik, opisują [pierwsze kroki](/guides/rtl-sdr-getting-started). Klawisze, które się tu przydają, znajdziesz w [skrótach klawiszowych RTL-SDR](/guides/rtl-sdr-keyboard-shortcuts).',
      },
    ],
    faqs: [
      {
        q: 'Dlaczego pasek pokazuje Gubienie próbek?',
        a: 'Przychodzi mniej próbek, niż obiecuje częstotliwość próbkowania, więc dane giną między odbiornikiem a kartą przeglądarki. Naciśnij Zmniejsz do na pasku albo Użyj w komunikacie, żeby zejść do wartości, którą odbiornik utrzyma, zwykle 1,8 MS/s, i sprawdź kabel, koncentrator i port USB.',
      },
      {
        q: 'Co znaczy AGC przy GAIN?',
        a: 'Wzmocnienie jest na Auto. Przy ręcznym wzmocnieniu pasek pokazuje zamiast tego wartość w dB.',
      },
      {
        q: 'Czy Przester znaczy, że odbiornik jest uszkodzony?',
        a: 'Nie. Znaczy, że silne sygnały obcinają przetwornik. Zmniejsz wzmocnienie albo dodaj filtr na silne pasmo; nic się nie psuje.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-keyboard-shortcuts',
    title: 'Skróty klawiszowe w trybie RTL-SDR',
    description:
      'Wszystkie klawisze obszaru roboczego RTL-SDR: strojenie i wpisywanie częstotliwości, tryby, widmo, nagrywanie, zakładki, skaner i wyszukiwanie, a do tego K, J i L przy odtwarzaniu pliku IQ.',
    section: 'connection',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'Klawisze strojenia, trybów, widma, nagrywania i wyszukiwania oraz klawisze odtwarzania plików IQ.',
    body: [
      {
        type: 'p',
        text: 'Obszar roboczy RTL-SDR da się obsługiwać z klawiatury. Naciśnij **?** na stronie odbiornika albo wybierz **Skróty klawiszowe** w Narzędziach radia, a zobaczysz listę, którą pokazuje sama aplikacja. To nie jest zestaw ATS Mini: tamten tryb ma własne klawisze, opisane w poradniku [Skróty klawiszowe i terminal](/guides/keyboard-shortcuts-terminal).',
      },
      { type: 'h2', text: 'Kiedy klawisze działają' },
      {
        type: 'ul',
        items: [
          'Na stronie odbiornika, gdy odbiornik nadaje strumień albo właśnie się rozłączył. Bez połączonego odbiornika klawisze nic nie robią.',
          'Nie podczas pisania w polu tekstowym i nie wtedy, gdy otwarte jest okno dialogowe, arkusz na telefonie albo paleta wyszukiwania: one przejmują klawiaturę.',
          'Nie z wciśniętym Ctrl, Alt albo ⌘, więc skróty przeglądarki działają jak zwykle.',
          'Nie na stronach z poradnikami. Panel radia nie ma tam skrótów, więc pisanie na stronie poradnika nigdy nie przestraja odbiornika. Jego pozycja skrótów w wyszukiwaniu otwiera listę z dopiskiem „Te klawisze działają na stronie odbiornika”.',
        ],
      },
      { type: 'h2', text: 'Strojenie' },
      {
        type: 'table',
        columns: ['Klawisz', 'Co robi'],
        rows: [
          ['↑ ↓', 'W odczycie częstotliwości: wybrana cyfra w górę albo w dół'],
          ['← →', 'W odczycie częstotliwości: wybór cyfry'],
          ['[ ]', 'Mniejszy albo większy krok strojenia'],
          ['C', 'Wyśrodkuj widok na aktywnym VFO'],
          ['PgUp PgDn', 'Poprzednie albo następne VFO'],
          ['Enter', 'Przejdź do odczytu częstotliwości i wpisz ją: `145,5M`, `7074k`, `162,4/12,5k`'],
          ['Delete, Backspace', 'Na karcie VFO: usuń to VFO (komunikat proponuje Cofnij)'],
        ],
      },
      { type: 'h2', text: 'Tryby' },
      {
        type: 'table',
        columns: ['Klawisz', 'Tryb'],
        rows: [
          ['N', 'NFM'],
          ['W', 'WFM'],
          ['A', 'AM'],
          ['U', 'USB'],
          ['L', 'LSB'],
          ['K', 'CW'],
          ['X', 'RAW'],
        ],
      },
      {
        type: 'p',
        text: 'Klawisz trybu zmienia aktywne VFO. Tryby bez klawisza, takie jak SAM i DSB, wybierzesz z listy trybów w pasku VFO.',
      },
      { type: 'h2', text: 'Widmo' },
      {
        type: 'p',
        text: 'Te klawisze działają, gdy widmo ma fokus: kliknij je albo przejdź do niego klawiszem Tab.',
      },
      {
        type: 'table',
        columns: ['Klawisz', 'Co robi'],
        rows: [
          ['+ −', 'Przybliż albo oddal'],
          ['0', 'Pokaż całe przechwytywanie'],
          ['P', 'Włącz albo wyłącz trzymanie pików'],
          ['Z', 'Zamroź obraz'],
          ['M', 'Dodaj marker'],
          ['F', 'Pełny ekran'],
          ['← →', 'Strój o krok'],
          ['↑ ↓', 'Węższe albo szersze pasmo'],
          ['Shift ← →', 'Przesuń widok'],
        ],
      },
      {
        type: 'p',
        text: 'Myszą: kółko nad widmem stroi o krok, z Ctrl (⌘ na Macu) zmienia szerokość pasma, a z Shift przesuwa pasmo przepustowe. Nad osią częstotliwości kółko przybliża i oddala. Na liście **Sygnały w widoku** **Enter** stroi do zaznaczonego sygnału, a **B** zapisuje go jako zakładkę.',
      },
      { type: 'h2', text: 'Dźwięk, nagrywanie i narzędzia' },
      {
        type: 'table',
        columns: ['Klawisz', 'Co robi'],
        rows: [
          ['Spacja', 'Wycisz albo przywróć dźwięk aktywnego VFO'],
          ['R', 'Zacznij albo zatrzymaj nagrywanie'],
          ['B', 'Dodaj częstotliwość aktywnego VFO do zakładek'],
          ['S', 'Otwórz skaner'],
          ['D', 'Otwórz dekodery (gdy aplikacja je oferuje)'],
          ['⌘K, Ctrl K', 'Wyszukiwanie'],
          ['?', 'Pokaż listę skrótów'],
        ],
      },
      { type: 'h2', text: 'Strojenie z wyszukiwania' },
      {
        type: 'p',
        text: 'W palecie wyszukiwania (⌘K na Macu, Ctrl K na innych systemach) możesz wpisać częstotliwość tak, jak przyjmuje ją odczyt, z opcjonalnym słowem trybu na końcu: `145,5 nfm`, `7074k usb`, `98,8 fm`. „fm” od 76 MHz w górę znaczy radiofonię WFM, a poniżej NFM. Sama liczba powyżej 2000 to kHz, więc `9580` to 9,58 MHz. Wybierz wiersz **Dostrój VFO … do …**, a aktywne VFO tam przejdzie. Wyszukiwanie znajduje też twoje zakładki i sceny oraz ustawienia i narzędzia odbiornika.',
      },
      { type: 'h2', text: 'Odtwarzanie pliku IQ' },
      {
        type: 'p',
        text: 'Gdy gra plik IQ, trzy litery zmieniają znaczenie: **K** odtwarza albo wstrzymuje, **J** cofa o 10 sekund, a **L** przeskakuje 10 sekund do przodu. CW i LSB wybierasz wtedy z listy trybów. Z połączonym odbiornikiem K i L znów przełączają tryby. Jak otworzyć plik, opisuje [nagrywanie i pliki IQ](/guides/rtl-sdr-recording-iq-files).',
      },
      {
        type: 'note',
        text: 'Nie masz klawiatury? Na telefonie i tablecie te same czynności są na ekranie: dotknij widma, żeby dostroić, rozsuń palce, żeby przybliżyć, przytrzymaj, żeby otworzyć menu akcji. Zobacz [poradnik o obszarze roboczym](/guides/rtl-sdr-workspace-spectrum-vfos).',
      },
    ],
  },

  {
    slug: 'switching-ats-mini-rtl-sdr',
    title: 'Przełączanie między ATS Mini a RTL-SDR',
    description:
      'Aplikacja obsługuje dwa rodzaje odbiorników. Jak menu Urządzenie przełącza między ATS Mini a RTL-SDR, co dzieje się z tym, który zostawiasz, i jakie ustawienia zostają.',
    section: 'connection',
    devices: ['ats-mini', 'rtl-sdr'],
    source: 'app',
    summary:
      'Menu Urządzenie, oznaczenie Eksperymentalne, co się rozłącza przy przełączeniu i jakie ustawienia zachowuje każdy odbiornik.',
    body: [
      {
        type: 'p',
        text: 'ATS Mini Controller obsługuje dwa rodzaje odbiorników: **ATS Mini** przez port szeregowy USB albo Bluetooth oraz odbiorniki **RTL-SDR** na USB przez WebUSB. Pracuje naraz z jednym z nich. Wybierasz go w menu **Urządzenie**, a reszta aplikacji idzie za tym wyborem: strona odbiornika, pasek stanu, dolny pasek na telefonie i panel radia na stronach z poradnikami.',
      },
      { type: 'h2', text: 'Gdzie jest przełącznik' },
      {
        type: 'p',
        text: 'Przycisk **Urządzenie** jest w nagłówku na każdej stronie i podaje odbiornik, którego używasz. Na telefonie ten sam wybór jest też w arkuszu **Więcej**. Są dwie opcje: **ATS Mini** („Odbiornik Si4732 · szeregowy lub Bluetooth”) i **RTL-SDR** („Radio programowalne na USB”), ta druga z oznaczeniem **Eksperymentalne**. Oznaczenie mówi prawdę: tryb RTL-SDR jest nowszy i wciąż ma niedoróbki.',
      },
      { type: 'h2', text: 'Co się dzieje przy przełączeniu' },
      {
        type: 'ul',
        items: [
          'Odbiornik, który zostawiasz, najpierw się rozłącza. W jednej karcie połączony może być tylko jeden.',
          'Zostawienie ATS Mini zamyka połączenie USB albo Bluetooth. Radio dalej gra samo, a jego komórki pamięci i ustawienia zostają w radiu.',
          'Zostawienie RTL-SDR zatrzymuje strumień. Trwające skanowanie się kończy, a trwające nagranie zostaje dokończone i zapisane do tej chwili.',
          'Strona odbiornika pokazuje wtedy kartę połączenia drugiego urządzenia. Przełączenie nigdy samo nie otwiera urządzenia: naciskasz Połącz.',
          'Wybranie urządzenia, które już jest wybrane, niczego nie zmienia.',
        ],
      },
      { type: 'h2', text: 'Co zostaje' },
      {
        type: 'p',
        text: 'Każdy odbiornik zachowuje swoje ustawienia. Dla ATS Mini aplikacja pamięta, jaki firmware wykryła albo jaki potwierdziłeś, i zaczyna od niego przy następnym połączeniu. Dla RTL-SDR zostają ustawienia każdego odbiornika, twoje zakładki, zapisane presety i ostatnie częstotliwości. Wszystko to jest zapisane w tej przeglądarce. Sam wybór też jest zapamiętany, więc następna wizyta otwiera się z urządzeniem, którego używałeś ostatnio.',
      },
      { type: 'h2', text: 'Co zmienia się na stronie' },
      {
        type: 'ul',
        items: [
          '**Strona odbiornika:** karty ATS Mini ustępują karcie połączenia RTL-SDR, a gdy odbiornik nadaje strumień, obszarowi roboczemu RTL-SDR.',
          '**Dolny pasek na telefonie:** Radio, Strojenie, Zakładki i Skaner zamiast Radio, Strojenie, Pamięć i Stacje.',
          '**Strony z poradnikami:** z połączonym odbiornikiem dostają z boku mały panel radia (na telefonie wąski pasek), dla ATS Mini albo dla RTL-SDR.',
          '**Menu i wyszukiwanie:** instalator firmware służy ATS Mini, więc w trybie RTL-SDR znika z menu i z palety wyszukiwania. Jego adres dalej działa, jeśli otworzysz go wprost.',
          '**Klawiatura:** każdy tryb ma własne klawisze. Zobacz [skróty ATS Mini](/guides/keyboard-shortcuts-terminal) i [skróty RTL-SDR](/guides/rtl-sdr-keyboard-shortcuts).',
        ],
      },
      {
        type: 'note',
        text: 'Oba odbiorniki mogą zostać podłączone. Aplikacja otwiera tylko ten, który wybierzesz, a przeglądarka za pierwszym razem pyta o zgodę dla każdego urządzenia.',
      },
      {
        type: 'p',
        text: 'Jak połączyć każdy z nich: [ATS Mini przez USB albo Bluetooth](/guides/connecting-usb-bluetooth), [RTL-SDR przez WebUSB](/guides/rtl-sdr-getting-started).',
      },
    ],
    faqs: [
      {
        q: 'Czy mogę używać ATS Mini i RTL-SDR jednocześnie?',
        a: 'Nie w jednej karcie. Aplikacja łączy naraz jeden odbiornik; przełączenie najpierw rozłącza drugi.',
      },
      {
        q: 'Czy przy przełączaniu tracę ustawienia?',
        a: 'Nie. Każdy odbiornik zachowuje swoje ustawienia, a zakładki i presety RTL-SDR zostają w przeglądarce. Po powrocie wszystko jest na miejscu.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-workspace-spectrum-vfos',
    title: 'Obszar roboczy RTL-SDR: widmo, VFO, wzmocnienie i squelch',
    description:
      'Odnajdź się w obszarze roboczym RTL-SDR: widmo i wodospad, kilka VFO w jednym przechwytywaniu, tryby, próbkowanie, wzmocnienie i przester, squelch oraz układ na telefonie.',
    section: 'sdr-start',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'Widmo i wodospad, kilka VFO naraz, tryby, próbkowanie, wzmocnienie, przester i squelch, na komputerze i na telefonie.',
    gear: [
      {
        gearSlug: 'rtl-sdr-antennas',
        productId: '4000312091059',
        blurb:
          'Gdy stacje FM przesterowują odbiornik, filtr zaporowy pasma radiofonicznego często pomaga lepiej niż obniżenie wzmocnienia.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Odbiornik RTL-SDR nie stroi się na jedną stację tak jak ATS Mini. Przechwytuje naraz cały wycinek widma, szeroki na kilka megaherców, a aplikacja programowo wyłuskuje z niego stacje. Z tego wynika cały obszar roboczy: widmo pokazuje ten wycinek, a każde VFO słucha jednego sygnału w jego środku.',
      },
      { type: 'h2', text: 'Układ ekranu' },
      {
        type: 'ul',
        items: [
          '**Pasek VFO** na górze: zakładki VFO, częstotliwość, potem tryb, szerokość pasma (BW), krok, zestaw, squelch i miernik sygnału. Wszystko, czego potrzebujesz w trakcie słuchania, jest tutaj.',
          '**Widmo i wodospad** pośrodku: na górze bieżące widmo, pod nim historia, a każde VFO narysowane jako kolorowe pasmo z literą.',
          '**Ustawienia odbiornika** po lewej: Źródło, Radio, Audio, Wyświetlacz i Nagrywanie. To konfiguracja, którą zmieniasz od czasu do czasu.',
          '**Panel boczny** po prawej: Zakładki, Stacje i Skaner.',
          '**Panel wyjścia** na dole: Sygnały w widoku, RDS, Nagrania i, gdy są dostępne, Dekodery.',
        ],
      },
      { type: 'h2', text: 'Strojenie' },
      {
        type: 'p',
        text: 'Kliknij sygnał na widmie, żeby przenieść tam aktywne VFO. Kółko myszy nad widmem stroi o krok; z **Ctrl** (⌘ na Macu) zmienia szerokość pasma, z **Shift** przesuwa pasmo przepustowe. Kółko nad osią częstotliwości przybliża, a przeciąganie jej przesuwa widok.',
      },
      {
        type: 'p',
        text: 'Żeby wpisać częstotliwość, ustaw fokus na odczycie i naciśnij **Enter**. Pole rozumie jednostki i szerokość: `145.5M`, `7074k`, `162.4/12.5k`. Strzałki zmieniają cyfrę, na której jesteś. Naciśnij **?**, żeby zobaczyć wszystkie skróty klawiszowe.',
      },
      {
        type: 'p',
        text: 'Tryby to **NFM** (wąskie FM: łączność dwukierunkowa, PMR, przemienniki krótkofalarskie), **WFM** (radiofonia FM), **AM** i **SAM** (lotnictwo, radiofonia krótkofalowa), **DSB**, **USB** i **LSB** (jedna wstęga boczna), **CW** (Morse) oraz **RAW**. Wybór trybu ustawia sensowną szerokość pasma; wbudowane zestawy (Radio FM, Lotnictwo, Głos 2 m / 70 cm, PMR446, Głos SSB, CW wąskie) jednym ruchem ustawiają szerokość, filtr i dźwięk dla całego rodzaju słuchania, nigdy częstotliwość.',
      },
      { type: 'h2', text: 'Kilka VFO naraz' },
      {
        type: 'p',
        text: 'Naciśnij **+** obok zakładek VFO, żeby dodać VFO, maksymalnie sześć. Nowe ląduje na najsilniejszym sygnale, którego nie pokrywa jeszcze żadne VFO, albo w pobliżu, i kopiuje tryb, szerokość pasma i squelch. Wszystkie grają razem; wyciszaniem i solo na pasku VFO wybierasz, co słyszysz. VFO działa tylko wtedy, gdy jego częstotliwość mieści się w przechwytywanym paśmie. Gdy wystroisz je poza nie, milknie, a pasek o tym mówi: wyśrodkuj przechwytywanie na nim albo sprowadź je z powrotem.',
      },
      { type: 'h2', text: 'Próbkowanie i decymacja' },
      {
        type: 'p',
        text: 'Częstotliwość próbkowania (w panelu **Źródło**) ustala, jak szeroki wycinek przechwytujesz: 2,4 MS/s pokazuje około 2,4 MHz. Szerzej znaczy więcej pasma USB i pracy procesora. Aplikacja oferuje od 0,25 do 3,2 MS/s i ostrzega powyżej 2,56 MS/s, gdzie wiele odbiorników zaczyna gubić próbki. **Info o urządzeniu i test USB** mierzy, co twój odbiornik i port USB naprawdę wytrzymują. Decymacja zawęża widok w aplikacji, dając drobniejsze szczegóły bez zmiany ustawień odbiornika.',
      },
      { type: 'h2', text: 'Wzmocnienie i przester' },
      {
        type: 'p',
        text: 'Wzmocnienie startuje w trybie **Auto**, który pasuje do większości słuchania. Ręczne wzmocnienie ma zakres od 0 do 49,6 dB; podnieś je dla słabych sygnałów, obniż, gdy silne przesterowują odbiornik. W **Stopniach wzmocnienia** ustawisz osobno trzy wzmacniacze tunera.',
      },
      {
        type: 'p',
        text: 'Gdy przetwornik odbiornika obcina sygnał, pasek stanu pokazuje plakietkę **Przester**. Przester słychać jako stacje pojawiające się tam, gdzie nie powinno ich być, albo podniesiony szum wszędzie. Najpierw obniż wzmocnienie. Jeśli winowajcą wciąż jest silna stacja FM albo pobliski nadajnik, filtr przed odbiornikiem zrobi więcej niż jakiekolwiek ustawienie.',
      },
      {
        type: 'p',
        text: 'Pole **Korekcja** poprawia błąd kwarcu odbiornika w ppm. Odbiorniki z TCXO (RTL-SDR Blog V3 i V4) mieszczą się zwykle w 1 ppm i nie potrzebują niczego. W pozostałych **Kalibruj** w Narzędziach radia zmierzy błąd na sygnale, którego częstotliwości jesteś pewien; najpierw daj odbiornikowi pięć minut na rozgrzanie.',
      },
      { type: 'h2', text: 'Squelch' },
      {
        type: 'p',
        text: 'Squelch trzyma VFO w ciszy, dopóki nie pojawi się sygnał. Próg ustawiasz na pasku VFO, w dBFS. **Auto** stawia go 6 dB nad szumem zmierzonym w tej chwili. W panelu **Radio** możesz otwierać squelch na SNR zamiast na poziomie, ustawić ogon, żeby końcówki słów nie były ucinane, a w NFM wymagać tonu CTCSS, żeby na wspólnym kanale słyszeć tylko jedną grupę.',
      },
      { type: 'h2', text: 'Na telefonie i tablecie' },
      {
        type: 'p',
        text: 'Na telefonie stroną jest widok Radio: częstotliwość, widmo i najczęściej używane przyciski. Ustawienia, Zakładki, Stacje i Skaner otwierają się jako arkusze z dolnego paska, a **Strojenie** otwiera klawiaturę z ostatnimi częstotliwościami i szybkimi pasmami. Dotknij widma, żeby stroić, rozsuń palce, żeby przybliżyć, i przytrzymaj, żeby otworzyć menu działań. W panelu **Audio** opcja **Graj dalej w tle** pozwala słuchać przy wyłączonym ekranie.',
      },
      {
        type: 'p',
        text: 'Szukasz czegoś do posłuchania? Zakładka **Stacje** ma [rozkład EiBi](/guides/eibi-schedule-browser), bieżące spoty krótkofalarskie (POTA, DX Cluster i PSK Reporter) oraz częstotliwości lotnicze w pobliżu. Resztę opisuje [skaner i zakładki](/guides/rtl-sdr-scanner-bookmarks).',
      },
    ],
  },

  {
    slug: 'rtl-sdr-hf-reception',
    title: 'Fale krótkie na RTL-SDR: upconverter V4, próbkowanie bezpośrednie i konwertery',
    description:
      'Jak słuchać KF (poniżej 24 MHz) na odbiorniku RTL-SDR w aplikacji: wbudowany upconverter Blog V4, próbkowanie bezpośrednie w innych odbiornikach, konwertery zewnętrzne i anteny, które to umożliwiają.',
    section: 'sdr-start',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'KF na Blog V4, próbkowanie bezpośrednie na V3 i innych odbiornikach, konwertery zewnętrzne i antenowa strona fal krótkich.',
    gear: [
      {
        gearSlug: 'antennas',
        productId: '1005006546131583',
        blurb:
          'Longwire przez unun 9:1 to najtańsza antena, która naprawdę działa na KF z odbiornikiem USB.',
      },
      {
        gearSlug: 'antennas',
        productId: '1005002061156302',
        blurb:
          'Aktywna pętla to cichy wybór na KF na balkonie, gdzie longwire zbiera szum z domowej instalacji.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Tuner w odbiorniku RTL-SDR zaczyna od około 24 MHz. Wszystko poniżej, czyli większość fal krótkich oraz fale średnie i długie, potrzebuje innej drogi do RTL2832U. Aplikacja oferuje trzy, w **Źródło → KF (0–28,8 MHz)**.',
      },
      { type: 'h2', text: 'RTL-SDR Blog V4: upconverter' },
      {
        type: 'p',
        text: 'Blog V4 ma wbudowany upconverter. Z KF ustawionym na **Auto · upconverter V4** wystarczy zestroić poniżej 28,8 MHz, a aplikacja sama go włączy; powyżej sama go wyłączy. Nie ma nic więcej do ustawiania, a zwykłe regulacje wzmocnienia zostają. Info o urządzeniu podaje KF przez upconverter od 0,5 do 28,8 MHz. V4 nie oferuje próbkowania bezpośredniego, więc ma do wyboru tylko **Auto**, **Konwerter zewnętrzny** i **Wył.**',
      },
      { type: 'h2', text: 'Inne odbiorniki: próbkowanie bezpośrednie' },
      {
        type: 'p',
        text: 'Większość innych odbiorników, w tym RTL-SDR Blog V3, potrafi podać sygnał z anteny prosto do RTL2832U, z pominięciem tunera. W takich odbiornikach **Auto** używa poniżej 24 MHz **gałęzi Q**, bo właśnie ją podłączają V3 i większość przerobionych odbiorników. **Próbkowanie bezpośrednie I** i **Próbkowanie bezpośrednie Q** pozwalają wybrać gałąź ręcznie, jeśli twój odbiornik jest okablowany odwrotnie.',
      },
      {
        type: 'p',
        text: 'Próbkowanie bezpośrednie działa, ale to kompromis. Nie ma przed nim tunera, więc nie ma wzmocnienia tunera ani filtrowania na wejściu: silne stacje z innej części KF mogą pojawiać się jako duchy, a próg szumów jest wyższy niż z upconverterem. Tu warto spróbować **RTL digital AGC** w panelu Źródło (przy wszystkim innym zostaw je wyłączone). Skromna antena często brzmi lepiej niż ogromna, bo jest mniej rzeczy, które mogą przesterować odbiornik.',
      },
      { type: 'h2', text: 'Konwerter zewnętrzny' },
      {
        type: 'p',
        text: 'Upconverter w osobnej obudowie, na przykład Ham It Up, przesuwa KF w górę, w zakres tunera. Wybierz **Konwerter zewnętrzny** i wpisz jego przesunięcie w **Przesunięcie konwertera** (podpowiedź w aplikacji podaje −125 MHz dla Ham It Up), a częstotliwości, które widzisz i wpisujesz, będą prawdziwymi częstotliwościami KF. Przesunięcie dotyczy całego odbiornika, więc po odłączeniu konwertera przestaw z powrotem na Wył.',
      },
      {
        type: 'note',
        text: 'Jeśli zestroisz niżej, niż sięga wybrana droga KF, aplikacja przesunie przechwytywanie na najniższy środek, jakiego może użyć, i powie ci o tym. Przy KF ustawionym na Wył. nic poniżej 24 MHz nie jest osiągalne.',
      },
      { type: 'h2', text: 'Anteny na KF' },
      {
        type: 'p',
        text: 'Mały dipol z zestawu jest o wiele za krótki na fale krótkie. Co działa, mniej więcej od najtańszego:',
      },
      {
        type: 'ul',
        items: [
          '**Przypadkowy drut** o długości od 5 do 20 m na zewnątrz, zasilany przez **unun 9:1**, z uziemieniem albo przeciwwagą po drugiej stronie. Tani, mocny i zaszumiony, jeśli biegnie wzdłuż domowej instalacji.',
          '**Pasywna pętla**, na przykład YouLoop: cicha i kierunkowa, więc obracając ją, wytłumisz lokalny szum. Daje mały sygnał, co lepiej pasuje do upconvertera V4 niż do próbkowania bezpośredniego.',
          '**Aktywna pętla albo aktywny whip**: zasilane przez bias-tee, dobre w ciasnych miejscach. Bias-T odbiornika daje 4,5 V; sprawdź, czy twoja antena pracuje przy takim napięciu, zanim na nim polegniesz.',
        ],
      },
      {
        type: 'p',
        text: 'Większość anten KF kończy się innym złączem niż SMA, więc potrzebna będzie przejściówka na SMA męskie; zobacz [poradnik o przejściówkach](/gear/adapters). Na KF szum znaczy więcej niż sygnał: odsuń antenę, a odbiornik na [przedłużaczu USB](/gear/accessories#rtl-sdr-usb), od ładowarek, monitorów i samego komputera.',
      },
      {
        type: 'p',
        text: 'Gdy już słyszysz fale krótkie, [rozkład EiBi](/guides/eibi-schedule-browser) w zakładce Stacje podpowie, kto nadaje, a dekodery takie jak FT8, WSPR, CW, RTTY, NAVTEX i faks pogodowy odczytają za ciebie wiele sygnałów KF (zobacz [dekodery](/guides/rtl-sdr-decoders)).',
      },
    ],
    faqs: [
      {
        q: 'Co jest lepsze na fale krótkie, V3 czy V4?',
        a: 'V4. Jego wbudowany upconverter zostawia w torze tuner i regulację wzmocnienia, a V3 dociera do KF przez próbkowanie bezpośrednie, które nie ma filtrowania na wejściu i ma wyższy próg szumów.',
      },
      {
        q: 'Dlaczego przy próbkowaniu bezpośrednim słyszę stacje na złej częstotliwości?',
        a: 'Próbkowanie bezpośrednie nie ma filtra przed przetwornikiem, więc silne sygnały z innej części widma mogą nakładać się na częstotliwość, na której jesteś. Zwykle pomaga krótsza antena albo filtr, a czasem też wyłączenie RTL digital AGC.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-recording-iq-files',
    title: 'Nagrywanie z RTL-SDR: dźwięk, IQ i odtwarzanie plików IQ',
    description:
      'Nagrywaj to, co słyszysz, albo surowe próbki IQ z odbiornika RTL-SDR w przeglądarce: formaty, foldery, nagrania sterowane squelchem i planowane oraz otwieranie i odtwarzanie pliku IQ.',
    section: 'sdr-use',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'Nagrywanie dźwięku i IQ, formaty i rozmiary plików, nagrania planowane i sterowane squelchem oraz odtwarzanie plików IQ.',
    body: [
      {
        type: 'p',
        text: 'Są dwa rodzaje nagrań. **Audio** zapisuje to, co słyszysz, jako zwykły plik WAV. **IQ** zapisuje surowe przechwytywanie: cały wycinek widma z każdym sygnałem w nim, więc możesz je później odtworzyć i stroić w nim tak, jakby działo się na żywo. **Oba** robi jedno i drugie naraz. Wybierz w **Nagrywanie → Nagrywaj**, a potem naciśnij przycisk nagrywania na pasku VFO albo klawisz **R**.',
      },
      { type: 'h2', text: 'Gdzie trafiają pliki' },
      {
        type: 'p',
        text: 'Naciśnij **Wybierz folder** w panelu Nagrywanie i raz wskaż folder; od tej pory każde nagranie trafia prosto do niego. Bez folderu nagrania dźwięku są trzymane w pamięci i po zatrzymaniu lądują w Pobranych, do limitu 200 MB. **Nagrania IQ zawsze wymagają folderu**, bo są duże. Wybór folderu wymaga przeglądarki Chromium.',
      },
      {
        type: 'p',
        text: 'Pole **Nazwa pliku** ustala wzór; częstotliwość, tryb i czas UTC są wstawiane w chwili startu nagrania. Aplikacja nigdy nie nadpisuje pliku: jeśli nazwa jest zajęta, zapisze „nazwa (2)” i tak dalej.',
      },
      { type: 'h2', text: 'Formaty i rozmiary' },
      {
        type: 'table',
        columns: ['Format', 'Co to jest', 'Do czego'],
        rows: [
          ['Audio · WAV 16-bit', 'Mały, odtworzysz go wszędzie', 'Zachowanie audycji albo łączności'],
          ['Audio · WAV 32-bit float', 'Pełna dynamika', 'Edycja albo późniejsze dekodowanie'],
          ['IQ · WAV u8', 'Próbki dokładnie takie, jakie wysyła odbiornik', 'Najmniejszy plik IQ; kończy się na 4 GiB'],
          ['IQ · WAV 16-bit', '16-bitowe IQ ze znakiem', 'Programy, które chcą 16 bitów; kończy się na 4 GiB'],
          ['IQ · RF64', 'WAV bez limitu 4 GiB', 'Długie nagrania'],
          ['IQ · SigMF', 'Plik danych plus plik metadanych', 'Udostępnianie i inne programy SDR'],
        ],
      },
      {
        type: 'p',
        text: 'IQ szybko rośnie. Przy 2,4 MS/s w formacie u8 odbiornik daje około 4,8 MB na sekundę, czyli blisko 17 GB na godzinę; panel Nagrywanie pokazuje tempo dla twoich ustawień. Obniż próbkowanie, jeśli potrzebujesz tylko wąskiego pasma. Zmiana próbkowania zatrzymuje nagranie IQ, a skanowania przeskakującego między przechwytywaniami nie da się w tym czasie uruchomić, bo plik IQ ma jedną częstotliwość środkową.',
      },
      { type: 'h2', text: 'Nagrywaj tylko to, co ważne' },
      {
        type: 'ul',
        items: [
          '**Tylko przy otwartym squelchu** pomija ciszę i zapisuje jeden plik na transmisję. Idealne na cichy kanał.',
          '**Zatrzymaj po** sam kończy każde nagranie po ustawionym czasie.',
          '**Harmonogram** planuje nagranie na później: czas startu, długość i nagrywane VFO. Aplikacja najpierw stroi to VFO. Żeby nagranie się odbyło, karta musi być otwarta, a odbiornik podłączony.',
        ],
      },
      {
        type: 'p',
        text: 'Gotowe nagrania pojawiają się w zakładce **Nagrania** na panelu wyjścia, gdzie możesz odtworzyć pliki dźwiękowe.',
      },
      { type: 'h2', text: 'Otwieranie pliku IQ' },
      {
        type: 'p',
        text: 'Plik IQ działa jak odbiornik, którego nie da się przestroić. Otworzysz go przyciskiem **Otwórz plik IQ** na karcie połączenia, w ustawieniach nagrywania albo poleceniem **Otwórz … jako źródło** przy gotowym nagraniu IQ. Możesz też upuścić plik na kartę połączenia. Plik jest czytany w przeglądarce i nigdy nie jest wysyłany. Działa to także tam, gdzie nie ma WebUSB, na przykład na iPhonie.',
      },
      {
        type: 'p',
        text: 'Aplikacja czyta IQ w plikach WAV i RF64 (8-bitowe, 16-bitowe albo 32-bit float, dwa kanały), SigMF oraz surowe pliki według rozszerzenia (`.bin` jako 8-bitowe bez znaku, `.raw` i `.iq` jako 32-bit float), od 48 kS/s do 3,2 MS/s. Potrzebuje częstotliwości środkowej i częstotliwości próbkowania. SigMF i nagrania samej aplikacji podają obie. Przy innych plikach zgaduje z nazwy (nazwy w stylu GQRX działają) i prosi o potwierdzenie; zgadnięty środek jest oznaczony, więc sprawdź go na widmie.',
      },
      {
        type: 'p',
        text: 'Podczas odtwarzania pojawia się pasek odtwarzania: odtwórz i wstrzymaj, suwak pozycji, zapętlenie i prędkości 0,5×, 1×, 2× i 4× (dźwięk słychać tylko przy 1×). **K** odtwarza i wstrzymuje, **J** i **L** skaczą o 10 s wstecz i do przodu. Możesz dodawać VFO, zmieniać tryby, puszczać skaner po nagranym paśmie i uruchamiać dekodery na pliku, ale nie możesz stroić poza pasmo, które zostało nagrane. Jeśli częstotliwość środkowa była zła, popraw ją w panelu **Źródło**; VFO zostaną na sygnałach, na których są.',
      },
      {
        type: 'note',
        text: 'Zmiany wprowadzone w trakcie odtwarzania pliku nie są zapisywane: sesja pliku pożycza ustawienia twojego ostatniego odbiornika i zostawia je bez zmian.',
      },
    ],
    faqs: [
      {
        q: 'Dlaczego nagranie IQ wymaga folderu?',
        a: 'Pliki IQ są duże, często kilka megabajtów na sekundę. Aplikacja zapisuje je prosto do wybranego folderu, zamiast trzymać je w pamięci.',
      },
      {
        q: 'Czy otworzę nagrania z SDR#, SDR++ albo GQRX?',
        a: 'Zwykle tak: pliki IQ WAV i RF64 z próbkami 8-bitowymi, 16-bitowymi albo float, SigMF oraz surowe pliki .bin, .raw i .iq. Jeśli plik nie podaje częstotliwości środkowej albo próbkowania, aplikacja zgaduje je z nazwy pliku i prosi o potwierdzenie.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-decoders',
    title: 'Dekodery w trybie RTL-SDR: co odczytują i jak ich używać',
    description:
      'Przegląd dekoderów w trybie RTL-SDR aplikacji, od FT8, CW i APRS po samoloty, statki, DAB+ i satelity pogodowe: czego każdy potrzebuje, jak go uruchomić i czego nigdy nie robią.',
    section: 'sdr-use',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'Co odczytuje każdy dekoder, wymagania co do próbkowania i trybu, eksport i granice: bez głosu, bez deszyfrowania.',
    gear: [
      {
        gearSlug: 'rtl-sdr-antennas',
        productId: '1005008959800162',
        blurb:
          'Antena na 1090 MHz to największy pojedynczy krok w górę przy odbiorze samolotów ADS-B.',
      },
      {
        gearSlug: 'rtl-sdr-antennas',
        productId: '4000312002656',
        blurb:
          'Zestaw dipolowy sprawdza się też jako dipol V do satelitów pogodowych w okolicy 137 MHz.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Dekodery zamieniają sygnały w tekst, tabele, mapy i obrazy: Morse’a w litery, odpowiedzi samolotów w pozycje na mapie, przelot satelity pogodowego w zdjęcie. Działają w przeglądarce, na tym samym strumieniu, którego słuchasz. Otwórz zakładkę **Dekodery** na panelu wyjścia (albo naciśnij **D**), wybierz **Dodaj dekoder** i wskaż jeden. Naraz mogą działać cztery.',
      },
      {
        type: 'p',
        text: 'Przed uruchomieniem pierwszego dekodera aplikacja pokazuje krótką informację. To, czy możesz odbierać, nagrywać, eksportować lub udostępniać dany sygnał, zależy od prawa w miejscu, w którym jesteś, i od twojej sytuacji, na przykład od tego, czy transmisja jest przeznaczona dla ciebie. To ty decydujesz, jak korzystasz z dekoderów, i ty za to odpowiadasz.',
      },
      { type: 'h2', text: 'Jak dekoder znajduje swój sygnał' },
      {
        type: 'p',
        text: 'Każdy dekoder czyta jedną z trzech rzeczy. Część czyta **dźwięk VFO** i potrzebuje tego VFO w określonym trybie: FT8 chce USB, CW chce CW. Część słucha **na częstotliwości w przechwytywanym paśmie** i zakłada tam własny kanał. Kilka czyta **całe przechwytywanie** i wymaga minimalnego próbkowania. Menu dodawania mówi przy każdym dekoderze, czego brakuje: złego trybu, częstotliwości poza przechwytywaniem, za niskiego próbkowania. Na widmie polecenie **Dekoduj tutaj** podsuwa dekodery, które zwykle pracują na tej częstotliwości.',
      },
      { type: 'h2', text: 'Co jest na liście' },
      {
        type: 'table',
        columns: ['Grupa', 'Dekodery', 'Warto wiedzieć'],
        rows: [
          ['Krótkofalarstwo', 'CW, RTTY, PSK31, FT8, FT4, WSPR, obrazy SSTV, APRS, pakiet AX.25 9600 bit/s, radiolatarnie NCDXF', 'FT8 i FT4 czytają dźwięk USB; FT8 pracuje w 15-sekundowych oknach UTC, więc pilnuj zegara komputera. Pozycje APRS widać na mapie.'],
          ['Lotnictwo', 'ADS-B, ACARS, VDL2, VOR i identyfikator ILS', 'ADS-B czyta przechwytywanie wokół 1090 MHz i wymaga co najmniej 2,0 MS/s, najlepiej 2,4. VOR ma oznaczenie „Nie do nawigacji”.'],
          ['Statki i morze', 'AIS, DSC (kanał 70 VHF), DSC (MF/HF), NAVTEX', 'AIS słucha obu kanałów w okolicy 162 MHz w jednym przebiegu.'],
          ['Pogoda i satelity', 'Faks pogodowy (KF), zdjęcia Meteor-M LRPT, alerty SAME/EAS (Ameryka Północna)', 'Prognozy przelotów LRPT korzystają z danych orbitalnych pobieranych na twoje żądanie i z zapisanego lokatora; obraz narasta linia po linii.'],
          ['Radiofonia', 'DAB+ (radio cyfrowe)', 'Wymaga dokładnie 2,048 MS/s. Usługi możesz posłuchać; zaszyfrowane są oznaczone i niedekodowane.'],
          ['Tony i przywołania', 'Tony CTCSS i DCS, DTMF, Selcall, lotniczy SELCAL, przywołania dwutonowe, pagery POCSAG', 'Dekoder tonów może sam ustawić usłyszany ton jako ton squelcha VFO.'],
          ['Sygnały czasu', 'DCF77, MSF, WWVB, JJY, WWV/WWVH, e-CzasPL', 'Dostrój dokładnie do częstotliwości stacji. Pierwszy czas pojawi się po dwóch, trzech minutach, gdy dwie kolejne minuty będą zgodne. Stacje długofalowe wymagają toru HF.'],
          ['Czujniki i radiopławy', 'Czujniki ISM, radiopławy 406 MHz, sygnał ELT 121,5 MHz', 'Stacje pogodowe i inne małe czujniki pojawiają się jako wiersze tabeli.'],
          ['Cyfrowa łączność dwukierunkowa', 'DMR, TETRA, dPMR, D-STAR', 'Tylko sygnalizacja: grupy rozmówców, identyfikatory, informacje o sieci. Bez głosu.'],
        ],
      },
      { type: 'h2', text: 'Czego dekodery nigdy nie robią' },
      {
        type: 'ul',
        items: [
          '**Nie odtwarzają głosu z łączności cyfrowej.** DMR, TETRA, dPMR i D-STAR pokazują tylko sygnalizację; aplikacja nie ma kodeka głosu.',
          '**Nie deszyfrują.** Zaszyfrowany ruch jest oznaczany jako zaszyfrowany i zostawiany w spokoju, w każdym dekoderze.',
          '**Nie nadają.** Odbiornik tylko odbiera.',
        ],
      },
      { type: 'h2', text: 'Odczyt i zachowanie wyników' },
      {
        type: 'p',
        text: 'Każdy działający dekoder dostaje kartę ze stanem (Nasłuch, Dekodowanie, Poza zakresem odbioru), tempem wiadomości i wyborem widoków: wiadomości, tabela, obraz albo mapa, zależnie od dekodera. Menu eksportuje to, co zebrał: CSV albo JSON w większości, KML dla tych z pozycjami (i GPX dla APRS, AIS i ADS-B), ADIF dla FT8, FT4 i WSPR, PNG dla obrazów. **Dodaj do dziennika** przenosi zdekodowaną stację do dziennika nasłuchu.',
      },
      {
        type: 'p',
        text: 'Dekodery zatrzymują się, gdy odbiornik się rozłączy. Kilka z nich działa w osobnym wątku (workerze), żeby strona pozostała responsywna; przeglądarka, która nie uruchamia workerów, nie wystartuje tych dekoderów. Dekodery działają też na [pliku IQ](/guides/rtl-sdr-recording-iq-files), co jest dobrym sposobem, żeby wypróbować dekoder na nagraniu, zanim przesiedzisz przelot na żywo.',
      },
    ],
    faqs: [
      {
        q: 'Czy aplikacja dekoduje głos DMR albo TETRA?',
        a: 'Nie. Pokazuje sygnalizację wysyłaną przez te systemy, na przykład identyfikatory i dane sieci, ale nie ma kodeka głosu i niczego nie deszyfruje.',
      },
      {
        q: 'Dlaczego dekoder jest wyszarzony w menu dodawania?',
        a: 'Brakuje czegoś, czego potrzebuje, a menu to nazywa: VFO we właściwym trybie, częstotliwości w przechwytywanym paśmie, wyższego albo dokładnego próbkowania albo wolnego miejsca (najwyżej cztery dekodery).',
      },
      {
        q: 'Kto odpowiada za to, co dekoduję?',
        a: 'Ty. To, co możesz odbierać, nagrywać, eksportować lub udostępniać, zależy od prawa w miejscu, w którym jesteś, i od twojej sytuacji, a aplikacja zostawia tę decyzję tobie.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-scanner-bookmarks',
    title: 'Skaner, zakładki i sceny w trybie RTL-SDR',
    description:
      'Skanuj pasmo, grupę zakładek albo własną listę częstotliwości odbiornikiem RTL-SDR w przeglądarce, trzymaj częstotliwości w zakładkach, zapisuj całe ustawienia jako sceny i importuj listy z SDR#, SDR++ i GQRX.',
    section: 'sdr-use',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'Skanowanie zakresu, zakładek i listy, progi i wykluczenia, zakładki i grupy, sceny oraz import z innych programów SDR.',
    body: [
      {
        type: 'p',
        text: 'Skaner, zakładki i stacje dzielą panel boczny. Zakładki to częstotliwości, które zachowujesz; skaner obserwuje wiele z nich albo cały zakres i czeka na aktywność.',
      },
      { type: 'h2', text: 'Jak działa skaner' },
      {
        type: 'p',
        text: 'Ponieważ odbiornik przechwytuje naraz megaherce, skaner nie przechodzi od kanału do kanału. Mierzy każdy kanał w przechwytywanym paśmie jednocześnie, wiele razy na sekundę. Dopiero gdy twoje kanały nie mieszczą się w jednym przechwytywaniu, przeskakuje między przechwytywaniami, a w czasie przeskoków widmo się zatrzymuje i VFO milkną. Jeśli możesz, trzymaj zakres w granicach próbkowania, a skanowanie będzie szybsze i cichsze.',
      },
      {
        type: 'p',
        text: 'Skaner używa **aktywnego VFO**: gdy kanał się otworzy, to VFO przenosi się tam i go słyszysz. Po zatrzymaniu wraca tam, gdzie było.',
      },
      { type: 'h2', text: 'Ustawienie skanowania' },
      {
        type: 'ul',
        items: [
          '**Skanuj:** **Zakres** (od, do i krok; domyślnie od 144,700 do 146,000 MHz co 12,5 kHz), twoje **Zakładki** (wszystkie albo jedna grupa) albo **Lista**, którą wpisujesz, po jednej częstotliwości w linii, na przykład `145.5M`, `7074k` albo `162.4/12.5k`.',
          '**Próg:** własny squelch VFO, **Auto** (10 dB nad szumem) albo poziom ustawiony przez ciebie w dBFS.',
          '**Postój** i **Wznów po:** jak długo skaner słucha, zanim zdecyduje, i jak długo kanał musi milczeć, zanim skaner pójdzie dalej.',
          '**Przy sygnale:** **Zatrzymaj i słuchaj**, **Zatrzymaj, aż pominę** albo **Zapisz i skanuj dalej**.',
        ],
      },
      {
        type: 'p',
        text: 'Gdy skaner zatrzyma się na kanale, możesz go **Pominąć** albo **Wykluczyć** kanał, który jest ciągle zajęty (nośna, lokalne źródło szumu), a skaner będzie go odtąd omijał; wykluczenia są zapisywane z twoimi ustawieniami. Widok **Aktywność** pokazuje, co i kiedy się otworzyło, a trafienia możesz wyeksportować do CSV. Skanowanie trwa dalej, gdy czytasz stronę z poradnikiem.',
      },
      { type: 'h2', text: 'Zakładki' },
      {
        type: 'p',
        text: 'Zakładkę dodasz przyciskiem zakładki na pasku VFO, klawiszem **B** albo przyciskiem **+** w zakładce Zakładki. Poza częstotliwością zakładka może pamiętać tryb, szerokość pasma i squelch, grupę, tagi, kolor i notatki. **Pokazuj na widmie** podpisuje ją w miejscu, w którym leży, a **Uwzględniaj w skanowaniu zakładek** dodaje ją do listy skanera. W **Sygnałach w widoku** (panel wyjścia) **B** zapisuje zaznaczony sygnał jako zakładkę.',
      },
      {
        type: 'p',
        text: 'Zakładki są przechowywane tylko w tej przeglądarce. Polecenie **Import, eksport** zrobi ich kopię w JSON.',
      },
      { type: 'h2', text: 'Sceny: całe ustawienia jednym kliknięciem' },
      {
        type: 'p',
        text: 'Scena to zakładka, która zapisuje cały odbiornik: środek przechwytywania, próbkowanie i decymację oraz każde VFO z jego częstotliwością i trybem. Zrób jedną dla zestawu częstotliwości lotniczych albo do słuchania kilku przemienników naraz, a **Zastosuj** przywróci wszystko. Sceny nigdy nie są skanowane ani rysowane na widmie. Możesz mieć ich do 100.',
      },
      { type: 'h2', text: 'Import z innych programów' },
      {
        type: 'p',
        text: 'Okno importu czyta własny JSON aplikacji, CSV, **SDR#** `frequencies.xml`, plik menedżera częstotliwości **SDR++** i **GQRX** `bookmarks.csv`. Przed importem pokazuje, ile zakładek i grup jest w pliku i ile z nich już masz. Dla duplikatów (ta sama częstotliwość i nazwa) wybierz **Scal (zachowaj obie)**, **Zastąp moją** albo **Pomiń**; zastąpienie nadpisuje tylko to, co plik faktycznie podaje, więc CSV bez notatek zostawi twoje notatki. Nic nie jest wysyłane.',
      },
      {
        type: 'note',
        text: 'Częstotliwości wpisane w arkuszu strojenia albo w polu częstotliwości są też zapamiętywane jako ostatnie, do sześciu, więc możesz do nich wrócić bez zakładki.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-troubleshooting',
    title: 'Problemy z RTL-SDR: zajęty odbiornik, gubione próbki i przester',
    description:
      'Rozwiąż typowe problemy z RTL-SDR w przeglądarce: odbiornik się nie pokazuje albo nie da się go otworzyć, strumień gubi próbki, sygnały przesterowują, odbiornik się rozłącza albo nieznany tuner otwiera się w trybie podstawowym.',
    section: 'sdr-start',
    devices: ['rtl-sdr'],
    source: 'app',
    summary:
      'Co znaczą błędy połączenia, gubione próbki i ograniczenia USB, przester, utracony odbiornik i tryb podstawowy.',
    gear: [
      {
        gearSlug: 'accessories',
        productId: '4000693349847',
        blurb:
          'Przedłużacz USB odsuwa odbiornik od szumu komputera i odciąża jego złącze.',
      },
      {
        gearSlug: 'accessories',
        productId: '1005008285063310',
        blurb:
          'Zatrzaskowe ferryty na przewodach USB i koncentrycznym przy odbiorniku tłumią szum, który wędruje po kablach.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Większość kłopotów z RTL-SDR mieści się w kilku grupach. Komunikaty aplikacji wskazują grupę; tutaj masz, co z każdą zrobić.',
      },
      { type: 'h2', text: 'Odbiornika nie ma na liście przeglądarki' },
      {
        type: 'ul',
        items: [
          'Sprawdź przeglądarkę: Chrome, Edge albo Opera na komputerze, Chrome na Androidzie. Safari i Firefox nie mają WebUSB i karta połączenia to mówi.',
          'Spróbuj innego portu USB i innego kabla, bez koncentratora. Na Androidzie sprawdź przejściówkę OTG i spróbuj koncentratora z własnym zasilaniem.',
          'Lista pokazuje tylko odbiorniki RTL2832U ze zwykłymi identyfikatorami USB. Odbiornik, który zgłasza coś innego, się nie pojawi.',
        ],
      },
      { type: 'h2', text: '„Windows używa swojego sterownika TV do tego odbiornika”' },
      {
        type: 'p',
        text: 'Przeglądarka widzi odbiornik, ale nie może go otworzyć. Zainstaluj WinUSB Zadigiem, jak opisują [pierwsze kroki](/guides/rtl-sdr-getting-started), a potem podłącz odbiornik ponownie. W Windowsie ten sam komunikat pojawia się też wtedy, gdy sterownik to już WinUSB, ale odbiornik ma otwarty coś innego: SDR#, SDR++, HDSDR, SDR Console albo inna karta tej aplikacji. Jeśli wraca po Zadigu, najpierw je zamknij, sprawdź w Zadigu, czy WinUSB jest na Interface 0 (nie na Interface 1) urządzenia z USB ID 0BDA 2838 albo 0BDA 2832, podłącz odbiornik ponownie i naciśnij **Spróbuj ponownie**.',
      },
      { type: 'h2', text: '„Odbiornik jest zajęty”' },
      {
        type: 'p',
        text: 'Inny program albo, w Linuksie, sterownik jądra `dvb_usb_rtl28xxu` ma otwarty odbiornik. Zamknij rtl_tcp, GQRX, SDR++ albo inny program SDR lub zablokuj sterownik jądra (komunikat błędu proponuje skopiowanie polecenia) i spróbuj jeszcze raz. Odbiornika może naraz używać tylko jeden program, a liczy się też druga karta przeglądarki. Ten komunikat aplikacja pokazuje w Linuksie. W Windowsie zajęty odbiornik daje komunikat „Windows używa swojego sterownika TV do tego odbiornika” (zobacz wyżej), a w macOS, Androidzie i ChromeOS „Nie udało się otworzyć odbiornika”.',
      },
      { type: 'h2', text: 'Gubione próbki' },
      {
        type: 'p',
        text: 'Jeśli odbiornik albo łącze USB nie nadąża, strumień traci próbki: dźwięk się rwie, pasek stanu pokazuje, ile ginie, a komunikat proponuje niższe próbkowanie. Uruchom **Info o urządzeniu i test USB**, żeby zobaczyć, jakie próbkowania twój odbiornik i port naprawdę wytrzymują. Powyżej 2,56 MS/s wiele odbiorników gubi dane; od 1,8 do 2,4 MS/s jest bezpiecznie na większości. Przyczyną może być obciążony komputer, wolny koncentrator, długi pasywny przedłużacz albo izolator USB. Izolatory USB na popularnym układzie ADuM3160 obsługują tylko tryb full-speed i w ogóle nie przeniosą strumienia.',
      },
      { type: 'h2', text: 'Przester' },
      {
        type: 'p',
        text: 'Plakietka **Przester** znaczy, że przetwornik odbiornika obcina sygnał. Obniż wzmocnienie albo przełącz je na Auto. Jeśli robi to wciąż jedno silne źródło, zwykle radiofonia FM albo pobliski nadajnik, filtr zaporowy na to pasmo działa lepiej niż mniejsze wzmocnienie wszędzie. Pomaga też odsunięcie anteny od źródła.',
      },
      { type: 'h2', text: 'Odbiornik się rozłączył' },
      {
        type: 'p',
        text: 'Luźny kabel, koncentrator, któremu zabrakło prądu, albo cofnięta zgoda zatrzymują strumień. Aplikacja pokazuje, kiedy to się stało, i zachowuje ustawienia oraz zakładki; trwające nagranie jest zapisane do tej chwili. Podłącz odbiornik ponownie i naciśnij **Połącz ponownie**: aplikacja poszuka tego samego odbiornika i otworzy go w tym samym trybie.',
      },
      { type: 'h2', text: '„Znaleziono RTL2832U, nie rozpoznano tunera”' },
      {
        type: 'p',
        text: 'Odbiornik odpowiedział, ale jego tuner to nie R820T, R820T2 ani R828D. **Kontynuuj w trybie podstawowym** daje widmo i nagrywanie przy stałym wzmocnieniu, bez strojenia i regulacji wzmocnienia. Tu trafiają odbiorniki z tunerem E4000, FC0012, FC0013 albo FC2580. **Kopiuj szczegóły** zbiera to, co zobaczyła aplikacja, gdybyś chciał to zgłosić.',
      },
      { type: 'h2', text: 'Szum wszędzie' },
      {
        type: 'p',
        text: 'Podniesiony próg szumów w całym widmie to zwykle lokalne zakłócenia, a nie wina odbiornika. Podłącz odbiornik przez przedłużacz USB, z dala od komputera i jego zasilacza, załóż ferryt na przewód USB i przenieś antenę na zewnątrz albo przynajmniej z dala od ekranów i ładowarek. Włącz **Usuń pik DC** w panelu Źródło, jeśli na środku widma stoi pik.',
      },
      {
        type: 'note',
        text: 'Pomiar filtra tunera (**Zmierz filtr tunera…** w panelu Źródło) to narzędzie eksperymentalne. Trwa około 6 minut i wymaga odłączonej anteny albo terminatora 50 omów przy wyłączonym bias-T; sygnały z anteny go przerywają.',
      },
    ],
  },

  {
    slug: 'rtl-sdr-choosing-stick-antennas',
    title: 'Wybór odbiornika RTL-SDR i anten',
    description:
      'Który odbiornik RTL-SDR kupić do tej aplikacji, R820T2 czy R828D, RTL-SDR Blog V3 czy V4, oraz które anteny, filtry i kable naprawdę pomagają na VHF, UHF i falach krótkich.',
    section: 'buying',
    devices: ['rtl-sdr'],
    source: 'buying',
    summary:
      'R820T2 czy R828D, Blog V3 czy V4, anteny na każde pasmo oraz filtry, LNA i kable warte zakupu.',
    gear: [
      {
        gearSlug: 'rtl-sdr-receivers',
        productId: '32936334224',
        blurb:
          'Tuner w pełni obsługiwany przez aplikację, TCXO, bias-T i zestaw dipolowy w jednym pudełku.',
      },
      {
        gearSlug: 'rtl-sdr-antennas',
        productId: '4000312002656',
        blurb:
          'Teleskopowy dipol z zestawu pokrywa większość VHF i UHF; to ten sam komplet sprzedawany osobno.',
      },
      {
        gearSlug: 'rtl-sdr-antennas',
        productId: '1005006140614746',
        blurb:
          'Dyskon słyszy wszystko od 25 MHz w górę bez przestrajania: antena dla skanera na dachu.',
      },
      {
        gearSlug: 'rtl-sdr-antennas',
        productId: '33011424874',
        blurb:
          'LNA przy antenie nadrabia długi odcinek kabla, zasilany z bias-T odbiornika.',
      },
    ],
    body: [
      {
        type: 'p',
        text: 'Wszystkie odbiorniki RTL-SDR mają ten sam układ Realtek RTL2832U, który zamienia radio w próbki. Różni je tuner przed nim, kwarc i dodatki wokół. W tej aplikacji to tuner decyduje, ile działa.',
      },
      { type: 'h2', text: 'Tuner: co obsługuje aplikacja' },
      {
        type: 'table',
        columns: ['Tuner', 'Gdzie go znajdziesz', 'W aplikacji'],
        rows: [
          ['R820T / R820T2', 'RTL-SDR Blog V3, Nooelec NESDR, większość odbiorników bez marki', 'Pełna obsługa; KF przez próbkowanie bezpośrednie'],
          ['R828D', 'RTL-SDR Blog V4', 'Pełna obsługa; KF przez wbudowany upconverter'],
          ['R828S', 'RTL-SDR Blog V4L', 'Obsługa podstawowa: strojenie od 24 MHz, na razie bez KF'],
          ['E4000, FC0012, FC0013, FC2580', 'Starsze i rzadkie odbiorniki', 'Tylko tryb podstawowy: widmo i nagrywanie, bez strojenia i wzmocnienia'],
        ],
      },
      {
        type: 'p',
        text: 'Z obsługiwanym tunerem aplikacja stroi od 24 MHz do około 1,7 GHz, a poniżej jedną z [dróg na KF](/guides/rtl-sdr-hf-reception).',
      },
      { type: 'h2', text: 'Blog V3 czy V4' },
      {
        type: 'p',
        text: 'Oba pochodzą od RTL-SDR Blog, mają TCXO (częstotliwość w granicach około 1 ppm, więc bez kalibracji), bias-T 4,5 V do zasilania LNA albo anteny aktywnej i metalową obudowę, która pomaga na szum. Różnica to KF. **V4** ma wbudowany upconverter, więc fale krótkie idą przez tuner z jego wzmocnieniem i filtrowaniem; do tego sam przełącza swoje filtry zaporowe na radiofonię FM i DAB. **V3** dociera do KF przez próbkowanie bezpośrednie, które działa, ale jest bardziej zaszumione i łatwiej je przesterować. Na VHF i UHF oba są blisko siebie.',
      },
      {
        type: 'p',
        text: 'RTL-SDR Blog zakończył serię V4 i sprzedaje teraz **V4L** (Lite) z tunerem R828S. Aplikacja obsługuje go w podstawowym zakresie: stroi od 24 MHz w górę jak inne odbiorniki, ale odbiór KF na V4L nie jest jeszcze obsługiwany (bez upconvertera i bez próbkowania bezpośredniego). Więcej przyjdzie, gdy właściciele opiszą, jak działa ich egzemplarz. V3 jest wciąż w sprzedaży, także jako **V3C** z gniazdem USB-C.',
      },
      {
        type: 'p',
        text: 'Tanie „tunery TV” bez marki z R820T2 też działają w aplikacji. Zwykle bardziej dryfują (brak TCXO, więc użyj **Kalibruj**), grzeją się, nie mają bias-T i zamiast SMA mają małe gniazdo MCX.',
      },
      { type: 'h2', text: 'Anteny według tego, co chcesz słyszeć' },
      {
        type: 'table',
        columns: ['Chcesz słuchać', 'Zacznij od', 'Potem'],
        rows: [
          ['Radiofonii FM, lotnictwa, VHF/UHF krótkofalarskiego, PMR', 'Teleskopowego dipola z zestawu, z ramionami na ćwierć fali', 'Dyskonu na zewnątrz, jak najwyżej'],
          ['Samolotów (ADS-B, 1090 MHz)', 'Dipola z zestawu z krótkimi ramionami (po około 7 cm)', 'Osobnej anteny na 1090 MHz przy oknie albo na zewnątrz'],
          ['Satelitów pogodowych (137 MHz)', 'Dipola z zestawu jako V, ramiona po około 53 cm, rozwarte na 120°, poziomo', 'Anteny QFH albo turnstile'],
          ['Fal krótkich (KF)', 'Longwire przez unun 9:1', 'Pętli aktywnej albo pasywnej, jeśli mieszkasz w mieście'],
        ],
      },
      {
        type: 'p',
        text: 'Ramię dipola powinno mieć mniej więcej ćwierć długości fali: w centymetrach to około 7100 podzielone przez częstotliwość w MHz. Daje to około 49 cm na 145 MHz i około 16 cm na 446 MHz.',
      },
      { type: 'h2', text: 'Filtry, LNA i kable' },
      {
        type: 'ul',
        items: [
          '**Filtr zaporowy pasma FM** (88–108 MHz), jeśli silne stacje FM przesterowują odbiornik, gdy słuchasz czegoś innego. V4 sam przełącza swój filtr, więc potrzebuje go rzadziej.',
          '**LNA** tylko przy długim albo stratnym kablu: umieść go przy antenie i zasil z bias-T odbiornika. Przy silnych nadajnikach pogarsza przester, zamiast pomagać.',
          '**Przedłużacz USB**, żeby odsunąć odbiornik od komputera, i **zatrzaskowe ferryty** na przewodach.',
          '**Przejściówkę USB OTG** do telefonu z Androidem i koncentrator z zasilaniem, jeśli telefon nie daje rady zasilić odbiornika.',
          '**Przejściówki na SMA męskie**, bo wiele anten kończy się złączem BNC, SO-239 albo F. Zobacz [poradnik o przejściówkach](/gear/adapters).',
        ],
      },
      {
        type: 'note',
        text: 'Bias-T podaje 4,5 V na gniazdo antenowe. Włączaj go tylko z czymś, co oczekuje zasilania. Antena, która zwiera prąd stały, jak pętla, dipol pętlowy albo pionowa antena zwarta do masy, może uszkodzić odbiornik. Aplikacja pyta przed włączeniem.',
      },
      {
        type: 'p',
        text: 'Każdy produkt na [stronach z akcesoriami](/gear) ma oznaczenie ATS Mini, RTL-SDR albo oba. Rzeczy wymienione wyżej znajdziesz na stronach [wersje odbiornika RTL-SDR](/gear/rtl-sdr-receivers), [anteny i filtry do RTL-SDR](/gear/rtl-sdr-antennas) oraz [akcesoria](/gear/accessories#rtl-sdr-usb).',
      },
    ],
    faqs: [
      {
        q: 'Który odbiornik RTL-SDR najlepiej działa z ATS Mini Controller?',
        a: 'Każdy z tunerem R820T, R820T2 albo R828D ma pełną obsługę. RTL-SDR Blog V3 to dziś bezpieczny wybór; V4 dodaje lepsze fale krótkie dzięki wbudowanemu upconverterowi.',
      },
      {
        q: 'Czy zadziała tani tuner TV bez marki?',
        a: 'Jeśli ma tuner R820T albo R820T2, tak. Licz się z większym dryfem częstotliwości niż w odbiorniku z TCXO, brakiem bias-T i mniejszym gniazdem antenowym MCX.',
      },
      {
        q: 'Czy potrzebuję LNA?',
        a: 'Zwykle nie. LNA pomaga, gdy długi kabel gubi sygnał między anteną a odbiornikiem. Przy krótkim kablu albo w pobliżu silnych nadajników głównie dokłada przester.',
      },
    ],
  },
];
