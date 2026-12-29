// Regulamin (/terms-of-service), art. 8 UŚUDE.
//
// THE POLISH TEXT IS BINDING; src/content/en/termsOfService.js is its
// translation and must mirror it block for block. Change both together and
// bump LEGAL_UPDATED in src/const/site.js on any material change. The feed
// validation rules quoted in section 6 mirror src/functions/heardValidation.js.
//
// Written in the third person ("Usługodawca"), never "ja".
// Rendered by src/components/DocumentPage via ProseBlocks.
import { CONTACT_EMAIL, LEGAL_ENTITY } from '../../const/site.js';

const MAIL = `[${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL})`;
const ADDRESS = `${LEGAL_ENTITY.street}, ${LEGAL_ENTITY.postalCode} ${LEGAL_ENTITY.city}`;

export const TERMS_OF_SERVICE = [
  {
    type: 'p',
    text: 'Niniejszy regulamin określa zasady korzystania z serwisu atsminiradio.com, w tym z aplikacji ATS Mini Controller. Jest regulaminem, o którym mowa w art. 8 ustawy z dnia 18 lipca 2002 r. o świadczeniu usług drogą elektroniczną. Można go w każdej chwili bezpłatnie przeczytać, zapisać i wydrukować.',
  },

  { type: 'h2', id: 'uslugodawca', text: '1. Usługodawca i definicje' },
  {
    type: 'p',
    text: `Serwis prowadzi ${LEGAL_ENTITY.owner}, przedsiębiorca działający pod firmą ${LEGAL_ENTITY.name}, ${ADDRESS}, NIP ${LEGAL_ENTITY.nip}, wpisany do Centralnej Ewidencji i Informacji o Działalności Gospodarczej. Adres e-mail: ${MAIL}.`,
  },
  {
    type: 'p',
    text: '„Usługodawca” oznacza podmiot wskazany wyżej, „Użytkownik” każdą osobę korzystającą z Serwisu, a „Serwis” stronę atsminiradio.com wraz z podstronami i aplikacją.',
  },

  { type: 'h2', id: 'uslugi', text: '2. Usługi' },
  {
    type: 'p',
    text: 'Wszystkie usługi są bezpłatne i nie wymagają zakładania konta. Usługodawca świadczy drogą elektroniczną następujące usługi:',
  },
  {
    type: 'ol',
    items: [
      '**Aplikacja ATS Mini Controller:** sterowanie odbiornikiem ATS Mini z przeglądarki przez USB lub Bluetooth, w tym strojenie, pamięć stacji, zrzuty ekranu, skaner widma, dziennik nasłuchu i dekodowanie dźwięku.',
      '**Tryb RTL-SDR:** odbiór sygnałów radiowych odbiornikiem RTL-SDR podłączonym przez USB albo z pliku IQ, w tym widmo, strojenie, nagrywanie, skaner i dekodery sygnałów.',
      '**Instalator firmware\'u:** wgrywanie oprogramowania do odbiornika przez USB.',
      '**Treści informacyjne:** poradniki, zasoby, dział „Akcesoria” i strona „O aplikacji”.',
      '**Dane pomocnicze** pochodzące od podmiotów trzecich: rozkład stacji EiBi, dane o propagacji i aktywności słonecznej, pogoda oraz spoty POTA, DX Cluster i PSK Reporter.',
      '**Kanał „Ostatnio słyszane”:** publikowanie wpisów z dziennika nasłuchu, które Użytkownik sam zdecyduje się udostępnić.',
      '**Udostępnianie radia:** umożliwienie osobom zaproszonym przez Użytkownika słuchania jego odbiornika w ich przeglądarkach oraz, jeśli Użytkownik na to pozwoli, jego strojenia, w ramach jednej sesji udostępniania.',
    ],
  },
  {
    type: 'p',
    text: 'Serwis zawiera oznaczone linki partnerskie do AliExpress. Znajdują się one przy produktach w dziale „Akcesoria”, do którego prowadzą też polecenia akcesoriów w poradnikach, na stronie zasobów i przy kanale „Ostatnio słyszane”. Jeśli Użytkownik kupi coś po kliknięciu takiego linku, Usługodawca może otrzymać prowizję. Nie zmienia to ceny płaconej przez Użytkownika.',
  },
  {
    type: 'p',
    text: 'Serwis nie jest oficjalnym produktem producenta odbiornika ATS Mini ani autorów jego firmware\'u.',
  },

  { type: 'h2', id: 'wymagania', text: '3. Wymagania techniczne' },
  {
    type: 'ul',
    items: [
      'urządzenie z dostępem do internetu i aktualna przeglądarka z włączoną obsługą JavaScript;',
      'do sterowania radiem: przeglądarka obsługująca Web Serial lub Web Bluetooth, czyli Chrome, Edge lub Opera na komputerze, Firefox w wersji 151 lub nowszej na komputerze (tylko USB) albo Chrome na Androidzie (tylko Bluetooth); Safari nie jest obsługiwane;',
      'odbiornik ATS Mini ze zgodnym firmware\'em oraz kabel USB lub Bluetooth;',
      'do instalatora firmware\'u: komputer, przeglądarka obsługująca Web Serial i połączenie USB;',
      'do udostępniania radia: Chrome, Edge lub Opera na komputerze, z podłączonym do niego radiem, którego wyjście słuchawkowe jest połączone z wejściem audio komputera; do słuchania udostępnionego radia i, jeśli udostępniający na to pozwoli, jego strojenia: aktualna przeglądarka obsługująca WebRTC;',
      'do zapamiętywania ustawień: przeglądarka, która pozwala zapisywać dane witryny.',
    ],
  },

  { type: 'h2', id: 'umowa', text: '4. Zawarcie i rozwiązanie umowy' },
  {
    type: 'p',
    text: 'Umowa o świadczenie usług zostaje zawarta, gdy Użytkownik zaczyna korzystać z Serwisu, i trwa, dopóki z niego korzysta. Użytkownik może ją rozwiązać w każdej chwili, bez podawania przyczyny i bez kosztów, po prostu przestając korzystać z Serwisu. Usługa publikacji wpisu w kanale „Ostatnio słyszane” zostaje wykonana z chwilą opublikowania wpisu.',
  },
  {
    type: 'p',
    text: 'Usługodawca może zakończyć świadczenie wybranej usługi lub całego Serwisu, np. z przyczyn technicznych lub prawnych. O planowanym zamknięciu Serwisu poinformuje na stronie z wyprzedzeniem, jeśli będzie to możliwe.',
  },

  { type: 'h2', id: 'zasady', text: '5. Zasady korzystania' },
  { type: 'p', text: 'Korzystając z Serwisu, Użytkownik nie może:' },
  {
    type: 'ul',
    items: [
      'dostarczać treści o charakterze bezprawnym;',
      'publikować w kanale „Ostatnio słyszane” wpisów fałszywych, zmyślonych lub wysyłanych masowo;',
      'zakłócać działania Serwisu, obchodzić jego zabezpieczeń i limitów ani przeciążać go zautomatyzowanymi zapytaniami;',
      'korzystać z udostępniania radia do rozpowszechniania programów nadawców wśród nieokreślonego kręgu odbiorców, np. przez opublikowanie linku do sesji udostępniania razem z hasłem;',
      'naruszać praw innych osób.',
    ],
  },

  { type: 'h2', id: 'moderacja', text: '6. Kanał „Ostatnio słyszane” i moderowanie treści' },
  {
    type: 'p',
    text: 'Wpisy do kanału są publikowane dobrowolnie. Udostępnianie jest wyłączone, dopóki Użytkownik sam go nie włączy w dzienniku nasłuchu albo nie opublikuje pojedynczego wpisu.',
  },
  {
    type: 'p',
    text: 'Przed zapisaniem każdy wpis jest sprawdzany automatycznie: format danych, czas odbioru (nie późniejszy niż bieżąca chwila i nie starszy niż 30 dni), emisja (AM, LSB, USB lub FM) i minimalny poziom sygnału. Nazwa stacji jest zapisywana tylko wtedy, gdy pasuje do publicznego wykazu EiBi, w przeciwnym razie wpis trafia do kanału bez nazwy. Liczbę żądań z jednego adresu IP ogranicza Cloudflare. Wpisy są wyświetlane od najnowszych, bez algorytmicznego wybierania ani promowania.',
  },
  {
    type: 'p',
    text: 'Usługodawca może usunąć wpis, który narusza prawo lub ten regulamin, np. jest fałszywy albo jest spamem. Decyzję podejmuje człowiek po przejrzeniu wpisu. Wszystkie wpisy są usuwane automatycznie po 30 dniach. Wpisy nie są powiązane z żadnym kontem ani adresem e-mail, więc Usługodawca zwykle nie ma możliwości poinformowania autora o usunięciu wpisu.',
  },

  { type: 'h2', id: 'zgloszenia', text: '7. Zgłaszanie nielegalnych treści i punkt kontaktowy' },
  {
    type: 'p',
    text: `Punktem kontaktowym dla Użytkowników oraz dla organów państw członkowskich Unii Europejskiej, Komisji Europejskiej i Europejskiej Rady ds. Usług Cyfrowych (art. 11 i 12 rozporządzenia (UE) 2022/2065, czyli aktu o usługach cyfrowych) jest adres ${MAIL}. Korespondencja jest prowadzona po polsku i po angielsku.`,
  },
  { type: 'p', text: 'Każdy, kto uważa, że w Serwisie jest nielegalna treść, może wysłać zgłoszenie na ten adres. Zgłoszenie powinno zawierać:' },
  {
    type: 'ul',
    items: [
      'wyjaśnienie, dlaczego treść jest zdaniem zgłaszającego nielegalna;',
      'dokładne wskazanie treści: adres strony, a w przypadku kanału „Ostatnio słyszane” także czas i częstotliwość wpisu;',
      'imię i nazwisko oraz adres e-mail zgłaszającego (nie są wymagane, jeśli zgłoszenie dotyczy przestępstw wykorzystywania seksualnego dzieci);',
      'oświadczenie, że zgłaszający działa w dobrej wierze, a informacje w zgłoszeniu są prawdziwe i kompletne.',
    ],
  },
  {
    type: 'p',
    text: 'Usługodawca potwierdza otrzymanie zgłoszenia, rozpatruje je niezwłocznie, starannie i obiektywnie, a o decyzji informuje zgłaszającego e-mailem. Zgłaszający może poprosić o ponowne rozpatrzenie sprawy, pisząc na ten sam adres, i dochodzić swoich praw przed sądem.',
  },

  { type: 'h2', id: 'zagrozenia', text: '8. Szczególne zagrożenia' },
  { type: 'p', text: 'Zgodnie z art. 6 ustawy o świadczeniu usług drogą elektroniczną Usługodawca informuje o zagrożeniach związanych z korzystaniem z Serwisu:' },
  {
    type: 'ul',
    items: [
      '**Instalator firmware\'u zapisuje pamięć odbiornika.** Niewłaściwy plik, rozłączenie kabla albo utrata zasilania w trakcie zapisu mogą sprawić, że radio przestanie się uruchamiać. Przed zapisem należy zrobić kopię zapasową, którą proponuje instalator, i postępować zgodnie z poradnikami [instalacji](/guides/installing-firmware) oraz [kopii zapasowej i odzyskiwania](/guides/firmware-backup-recovery) firmware\'u.',
      '**Dostęp do portu szeregowego i Bluetooth** przeglądarka przyznaje tylko urządzeniu wybranemu przez Użytkownika. Nie należy wybierać urządzeń, których się nie rozpoznaje.',
      '**Udostępnianie radia** daje każdemu, kto ma link i hasło, dostęp do dźwięku radia, jego odczytów i, jeśli Użytkownik na to pozwoli, do jego strojenia. Z linku można dołączyć do sesji, dopóki Użytkownik nie zatrzyma udostępniania albo jego przeglądarka nie pozostanie przez 2 minuty bez połączenia z Serwisem; osoby, które już dołączyły, mają dostęp do czasu, gdy Użytkownik zatrzyma udostępnianie lub zamknie stronę albo gdy sesja wygaśnie po tych 2 minutach bez połączenia. Przeglądarka Użytkownika i przeglądarka każdej osoby, która dołączy, widzą nawzajem swoje adresy IP. To Użytkownik decyduje, komu przekaże link i hasło.',
      '**Dane pomocnicze** (rozkłady, propagacja, pogoda, spoty) pochodzą od podmiotów trzecich. Mogą być niepełne lub nieaktualne i nie nadają się do zastosowań, od których zależy czyjeś bezpieczeństwo.',
      '**Linki zewnętrzne** prowadzą do serwisów innych firm, które działają na własnych zasadach.',
      '**Ogólne zagrożenia w internecie**, np. złośliwe oprogramowanie i podszywanie się pod znane serwisy (phishing). Serwis nigdy nie prosi o hasła do kont ani dane kart płatniczych (nie ma kont; jedyne hasło, o które prosi, to hasło, które osoba udostępniająca radio przekazuje swoim gościom), a wpłaty są przyjmowane wyłącznie przez Buy Me a Coffee.',
    ],
  },
  {
    type: 'p',
    text: 'Serwis zapisuje na urządzeniu Użytkownika dane potrzebne do działania: plik cookie z wersją językową, ustawienia aplikacji i pamięć podręczną. Ich funkcje i cel opisuje [polityka prywatności](/privacy-policy).',
  },

  { type: 'h2', id: 'odpowiedzialnosc', text: '9. Odpowiedzialność' },
  {
    type: 'p',
    text: 'Serwis jest bezpłatny. Usługodawca dba o jego poprawne działanie, ale nie gwarantuje nieprzerwanej dostępności, współpracy z każdą wersją odbiornika i jego firmware\'u ani poprawności danych pochodzących od podmiotów trzecich.',
  },
  {
    type: 'p',
    text: 'Serwis udostępnia narzędzia do odbioru i dekodowania sygnałów radiowych. Wyłącznie Użytkownik odpowiada za to, aby odbieranie, nagrywanie, eksportowanie, udostępnianie lub inne wykorzystanie danego sygnału lub jego treści było zgodne z prawem obowiązującym w miejscu, w którym się znajduje, i w danych okolicznościach. Usługodawca nie kontroluje tego, jak Użytkownicy korzystają z tych narzędzi i z odebranych treści, i nie ponosi za to odpowiedzialności.',
  },
  {
    type: 'p',
    text: 'Usługodawca nie odpowiada za szkody wynikające z korzystania z Serwisu niezgodnie z regulaminem lub instrukcjami, za działanie serwisów i usług podmiotów trzecich ani za przerwy w działaniu Serwisu, którym nie mógł zapobiec. Te postanowienia nie wyłączają ani nie ograniczają odpowiedzialności Usługodawcy za szkodę wyrządzoną umyślnie ani odpowiedzialności wobec konsumentów w zakresie, w jakim przepisy prawa nie pozwalają jej wyłączyć lub ograniczyć.',
  },

  { type: 'h2', id: 'reklamacje', text: '10. Reklamacje' },
  {
    type: 'p',
    text: `Reklamację dotyczącą Serwisu można złożyć e-mailem na adres ${MAIL}. Należy opisać problem. Usługodawca odpowiada na reklamację w ciągu 14 dni od jej otrzymania, na adres e-mail, z którego została wysłana.`,
  },
  {
    type: 'p',
    text: 'Konsument może też skorzystać z pozasądowych sposobów rozwiązywania sporów, np. zwrócić się o pomoc do organizacji konsumenckiej lub właściwego rzecznika konsumentów, a w sporze z przedsiębiorcą z innego państwa Unii Europejskiej do Europejskiego Centrum Konsumenckiego.',
  },

  { type: 'h2', id: 'wsparcie', text: '11. Dobrowolne wsparcie' },
  {
    type: 'p',
    text: 'Użytkownik, dla którego Serwis jest przydatny, może zostawić dobrowolny napiwek przez serwis Buy Me a Coffee. Napiwek jest podziękowaniem za bezpłatnie udostępniany Serwis, a nie ceną za jakąkolwiek usługę. Nie daje dostępu do dodatkowych funkcji ani innych korzyści, a Serwis działa tak samo dla wszystkich.',
  },
  {
    type: 'p',
    text: 'Wpłatę obsługują Buy Me a Coffee (Publisherr Inc) i Stripe na zasadach określonych w ich regulaminach. Usługodawca nie przechowuje danych kart płatniczych.',
  },
  {
    type: 'p',
    text: '**Zwroty.** W ciągu 14 dni od wpłaty można poprosić o jej zwrot bez podawania przyczyny. Wpłata dokonana przez pomyłkę (np. w złej kwocie albo dwukrotnie) lub bez zgody posiadacza karty jest zwracana także po tym terminie. Zwracana jest cała kwota, na kartę lub rachunek, z którego zapłacono, w ciągu 14 dni od otrzymania prośby. Jak zgłosić zwrot, opisuje [strona pomocy](/support).',
  },
  {
    type: 'p',
    text: 'Te zasady nie ograniczają uprawnień wpłacającego wobec banku lub wydawcy karty ani innych praw, które przysługują mu na podstawie przepisów.',
  },
  {
    type: 'p',
    text: 'Na stronie „Sponsorzy” Usługodawca publikuje anonimowe podsumowanie wpłat z ostatnich 30 dni: ich sumę i liczbę oraz dzień i kwotę każdej wpłaty, bez żadnych danych wspierających. Strona „Sponsorzy” i odnośnik do niej mogą być niedostępne w niektórych krajach.',
  },

  { type: 'h2', id: 'prawa-autorskie', text: '12. Prawa autorskie' },
  {
    type: 'p',
    text: 'Treści Serwisu, w tym teksty, grafiki i kod aplikacji, są chronione prawem autorskim. Można z nich korzystać w granicach dozwolonego użytku. Nazwy i znaki towarowe innych podmiotów należą do ich właścicieli. Licencje wykorzystanych komponentów open source opisuje strona [O aplikacji](/about).',
  },
  {
    type: 'p',
    text: 'Publikując wpis w kanale „Ostatnio słyszane”, Użytkownik zgadza się na jego nieodpłatne wyświetlanie w Serwisie i udostępnianie przez publiczne API przez cały czas przechowywania wpisu.',
  },

  { type: 'h2', id: 'dane-osobowe', text: '13. Dane osobowe' },
  { type: 'p', text: 'Zasady przetwarzania danych osobowych opisuje [polityka prywatności](/privacy-policy).' },

  { type: 'h2', id: 'zmiany-regulaminu', text: '14. Zmiany regulaminu' },
  {
    type: 'p',
    text: 'Usługodawca może zmienić regulamin z ważnych przyczyn, takich jak zmiana przepisów, zmiana lub dodanie funkcji Serwisu albo względy bezpieczeństwa. Nowa wersja obowiązuje od dnia opublikowania jej na tej stronie. Do wpisów opublikowanych i wpłat dokonanych wcześniej stosuje się wersję obowiązującą w chwili ich dokonania.',
  },

  { type: 'h2', id: 'postanowienia-koncowe', text: '15. Postanowienia końcowe' },
  {
    type: 'p',
    text: 'Regulamin podlega prawu polskiemu. Konsument mieszkający w innym państwie nie traci ochrony, którą dają mu bezwzględnie obowiązujące przepisy tego państwa. Spory z konsumentami rozstrzyga sąd właściwy według przepisów ogólnych, a spory z przedsiębiorcami sąd właściwy dla siedziby Usługodawcy.',
  },
  {
    type: 'p',
    text: 'Regulamin jest dostępny po polsku i po angielsku. W razie rozbieżności rozstrzyga wersja polska. Regulamin obowiązuje od daty podanej na początku strony.',
  },
];
