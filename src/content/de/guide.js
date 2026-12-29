// German text for the guides with the most German search traffic. Every other
// guide stays English on /de (see contentLocale.js). A translation replaces
// only the fields below; slug, section, devices, source and the gear list come
// from the English article (see getLocalizedArticle in src/content/guide.js).
// `src/content/de/translations.test.js` pins these to their English originals.

export const GUIDE_TRANSLATIONS = {
  'firmware-versions': {
    contentLocale: 'de',
    title: 'Firmware-Versionen: Was ab 2.34 möglich ist',
    description:
      'Wie sich die App an die Firmware deines ATS Mini anpasst und welche Funktionen (schnelles Abstimmen, Bluetooth und mehr) Firmware 2.34 oder neuer brauchen.',
    summary:
      'Wie sich die App an deine Firmware anpasst und welche Funktionen 2.34+ brauchen (schnelles Abstimmen, Bluetooth und mehr).',
    sourceLabel: 'Nachschlagen',
    sectionTitle: 'Nachschlagen',
    body: [
      {
        type: 'p',
        text: 'Die App liest die Firmware-Version deines Radios aus dem Statusstrom und passt sich automatisch an, du musst dich also in der Regel nicht darum kümmern. Diese Seite ist für den Fall gedacht, dass du wissen willst, warum eine Funktion da ist oder fehlt. Es geht um die **offizielle Firmware** und ihre Versionsnummern; wenn du den Monster-Fork oder die Firmware von H. J. Berndt installiert hast, lies stattdessen [Alternative Firmware](/guides/alternative-firmware).',
      },
      { type: 'h2', text: 'Was Firmware 2.34 oder neuer braucht' },
      {
        type: 'ul',
        items: [
          'Steuerung über **Bluetooth LE**. Ältere Firmware kann nur USB.',
          '**Schnelles Abstimmen**: Das Radio landet in einem Schritt auf der Frequenz, statt die Skala abzulaufen. Siehe [Abstimmen](/guides/tuning-frequency-steps).',
          'Der neuere Befehlssatz für den Theme-Editor, den die App nutzt.',
        ],
      },
      {
        type: 'p',
        text: 'Ein Unterschied läuft in die andere Richtung, und nur hier nimmt ein Update etwas weg: **der CB-Bereich.** Firmware unter 2.34 bietet beim CB-Band 25–30 MHz; ab 2.34 sind es nur noch 25–28 MHz, das obere Stück von 28–30 MHz geht also verloren. Beide Bereiche wurden hier an echter Hardware gemessen, 2.33 gegen 2.38, und die README des Firmware-Repositorys gibt es genau falsch herum an.',
      },
      {
        type: 'p',
        text: 'Ab Firmware 2.34 ist die USB-Fernsteuerung außerdem **standardmäßig aus**. Du schaltest sie einmalig mit **USB Port → Ad hoc** ein. Siehe [ATS Mini verbinden](/guides/connecting-usb-bluetooth).',
      },
      { type: 'h2', text: 'Was spätere Versionen geändert haben (2.41 bis 2.48)' },
      {
        type: 'p',
        text: 'Nach 2.42 hat das Fernsteuerprotokoll, das die App spricht, seine Befehle und seine Statuszeile behalten, also funktioniert jede Version bis 2.48 mit der App, wie sie ist. Was sich aus Sicht der App geändert hat:',
      },
      {
        type: 'ul',
        items: [
          '**2.41** schickt [Screenshots](/guides/screenshots-and-gallery) als rohe Bytes, halb so viele Daten wie die ältere Textform, also ist eine Aufnahme über USB in ein, zwei Sekunden fertig.',
          '**2.42** gibt jedem [Speicherplatz](/guides/memory-channels) einen Namen mit bis zu 9 Zeichen.',
          '**2.43** stimmt SSB auf einem festen 28-kHz-Raster ab: Die Statuszeile meldet jetzt den Rasterpunkt plus einen **BFO** von bis zu ±14 kHz, und die App zählt beides wie bisher zusammen. Der erste Start nach einem Update von 2.42 oder älter setzt Frequenz, Betriebsart, Schrittweite, Bandbreite und [SSB-Kalibrierung](/guides/calibration-ssb) jedes Bands auf die Standardwerte zurück; die Speicherplätze bleiben. Die Version hat außerdem die Fernsteuerung über USB und Bluetooth zuverlässiger gemacht und im Menü des Radios VFO-A/B-Plätze und einen Off Timer ergänzt.',
          '**2.45** hat fehlende, abgeschnittene oder vermischte RDS-Sendernamen und -Texte behoben und im RDS-Menü die Wahl Off ergänzt. Siehe [RDS & FM-Extras](/guides/rds).',
          '**2.46** hat Suchlauf und Scan bei Radios mit eigenen DSP-Patches verbessert und behält Stummschaltung und Rauschsperre beim Wechsel von Band und Betriebsart.',
          '**2.47** und **2.48** haben **CAT TS-2000** und **FM-DX** in die Menüs USB Port, TCP Port und Bluetooth aufgenommen, für Programme zur Radiosteuerung und FM-DX-Programme. Die App braucht **Ad hoc**: In den beiden anderen antwortet ihr das Radio nicht. 2.47 hat außerdem die eigene Webseite des Radios nach **ats-mini.local** verlegt und erlaubt, den Empfänger umzubenennen, was auch seinen Bluetooth-Namen ändert.',
        ],
      },
      {
        type: 'p',
        text: 'VFO A/B, der Off Timer, die Encoder-Beschleunigung und die WLAN-Einstellungen gibt es nur am Radio und auf seiner Webseite: Das Fernsteuerprotokoll hat dafür keine Befehle, also zeigt und ändert die App sie nicht. Diese Webseite verlangt keine Anmeldung, bis du eine einrichtest, und das eigene WLAN des Radios hat kein Passwort. Wer in Reichweite ist, kann so die im Radio gespeicherten WLAN-Passwörter lesen oder die Firmware austauschen. Mehr dazu in der [Verbindungsanleitung](/guides/connecting-usb-bluetooth).',
      },
      { type: 'h2', text: 'Ältere Firmware funktioniert weiterhin' },
      {
        type: 'p',
        text: 'Auch mit älterer Firmware funktionieren USB-Fernsteuerung, Abstimmen, Speicher, Screenshots und der Rest. Die App weicht einfach auf das langsamere schrittweise Abstimmen aus und blendet aus, was die Firmware nicht kann. Du verlierst Komfort, keine Grundfunktion. Für die Hardware gilt dasselbe: Eine ältere V3S-Platine hat dieselben 2.34-Funktionen wie eine V4. Die Unterschiede zwischen den Revisionen stehen unter [ATS-Mini-Versionen](/gear/ats-mini-radio).',
      },
      { type: 'h2', text: 'Firmware, die nicht die offizielle ist' },
      {
        type: 'p',
        text: 'Es gibt zwei Alternativen, und die App kommt mit beiden zurecht: den **Monster-Fork**, der auf der offiziellen Firmware aufbaut, und die Firmware von **H. J. Berndt**, ein eigenständiges Projekt, das das offizielle Protokoll gar nicht spricht. Du musst der App nicht sagen, welche du hast; nur in einem Ausnahmefall fragt sie nach. Was sich auf dem Bildschirm ändert und welche Funktionen den Wechsel überstehen, steht unter [Alternative Firmware](/guides/alternative-firmware).',
      },
      { type: 'h2', text: 'Firmware aktuell halten' },
      {
        type: 'p',
        text: 'Neue Firmware bringt Funktionen und Fehlerbehebungen. Auf dieser Website gibt es einen [Firmware-Installer](/firmware), der ein Release aus dem Browser per USB auf das Radio schreibt: Er liest den PSRAM-Typ vom Chip, warnt bei einem Archiv für die andere Platinenart und bietet vorher eine Sicherung des aktuellen Images an. [Firmware installieren](/guides/installing-firmware) führt durch den Ablauf und beschreibt auch die Desktop-Werkzeuge.',
      },
      {
        type: 'note',
        text: 'Du weißt nicht, welche Version du hast? Sie steht nach dem Verbinden im [Statusfeld](/guides/reading-the-status-panel).',
      },
    ],
  },

  'ats-mini-versions-compared': {
    contentLocale: 'de',
    title: 'ATS Mini V3, V4 und V4b im Vergleich: Gibt es eine V5?',
    description:
      'AMNVOLT ATS Mini V3, V3S, V4 und V4b im Vergleich: was sich geändert hat, was gleich blieb, welche du kaufen solltest und warum „V5“-Angebote verdächtig sind.',
    summary:
      'Was sich zwischen den Hardware-Revisionen wirklich geändert hat, was gleich blieb und welche du heute kaufen solltest.',
    sourceLabel: 'Kaufberatung',
    sectionTitle: 'Auswahl und Kauf',
    body: [
      {
        type: 'p',
        text: 'Das ATS Mini hat mehrere Platinenrevisionen hinter sich: V1, V2, V3, V3S, dann V4 (mit den Varianten V4a und V4b, Letztere offen als „V4B“ verkauft). Die Versionsnummern lassen größere Unterschiede vermuten, als es gibt: Empfänger, Prozessor und Display sind bei jeder Revision gleich, und alle laufen mit derselben offenen [Firmware](/guides/firmware-versions). Geändert haben sich die Antenneneingangsstufe, ein Akku-Fehler, das Gehäuse und die Verdrahtung für das Dekodieren am Gerät. Hier der ehrliche Vergleich.',
      },
      { type: 'h2', text: 'Die Vergleichstabelle' },
      {
        type: 'table',
        columns: ['', 'V3', 'V3S', 'V4', 'V4b'],
        rows: [
          ['Empfängerchip', 'SI4732', 'SI4732', 'SI4732', 'SI4732'],
          ['Prozessor', 'ESP32-S3', 'ESP32-S3', 'ESP32-S3', 'ESP32-S3'],
          ['Display', '1,9″ Farbe (identisch)', 'Gleich', 'Gleich', 'Gleich'],
          ['Empfangsbereich', '150 kHz–30 MHz + UKW 64–108 MHz', 'Gleich', 'Gleich', 'Gleich'],
          ['Hochohmiger Eingang (JFET) für die Stabantenne', 'Ja, hier eingeführt', 'Ja', 'Ja', 'Ja'],
          [
            'Akkuentladung im ausgeschalteten Zustand',
            '**Betroffen**: JFET-Stufe hängt an der ungeregelten Akkuleitung',
            'Behoben (auf die geregelte Leitung verlegt)',
            'Nicht betroffen',
            'Nicht betroffen',
          ],
          [
            'CW/RTTY dekodieren ohne Löten',
            'Nein, braucht einen Ein-Draht-Umbau',
            'Nein, braucht einen Ein-Draht-Umbau',
            'Nur mit V4a/V4b-Platine',
            'Ja, Audioabgriff zum ESP32 ab Werk',
          ],
          [
            'Gehäuse',
            'Kunststoff, AMNVOLT-Aufdruck',
            'Kunststoff, AMNVOLT-Aufdruck',
            'Stabileres Kunststoffgehäuse',
            'Stabileres Kunststoffgehäuse',
          ],
          ['Antennenbuchse', 'SMA female', 'SMA female', 'SMA female', 'SMA female'],
          ['Akku', 'Eingebaut, wiederaufladbar, USB-C', 'Gleich', 'Gleich', 'Gleich'],
          ['Läuft mit aktueller Firmware (2.34+)', 'Ja', 'Ja', 'Ja', 'Ja'],
          ['Funktioniert mit dieser App', 'Ja', 'Ja', 'Ja', 'Ja'],
          [
            'Noch im Handel',
            'Abgelöst, kauf lieber eine V3S',
            'Ja (günstige Wahl)',
            'Ja',
            'Ja (aktuelle Top-Revision)',
          ],
        ],
      },
      {
        type: 'note',
        text: 'Die Akkukapazität wird bei neueren Revisionen mit rund 800 mAh beworben, wir haben das aber nicht je Version geprüft, deshalb nennt die Tabelle keine Unterschiede je Revision. Auch die genauen Abweichungen zwischen den internen Platinen V4a und V4b jenseits des Audioabgriffs ab Werk sind nicht offiziell dokumentiert.',
      },
      { type: 'h2', text: 'Was jede Revision wirklich geändert hat' },
      {
        type: 'p',
        text: 'Die **V3** brachte die hochohmige JFET-Eingangsstufe, dank der die kurze Stabantenne so gut funktioniert, und zugleich einen echten Fehler: Die Stufe hing an der ungeregelten Akkuleitung, frühe V3-Platinen ziehen deshalb auch ausgeschaltet einige Milliampere. Die **V3S** ist die korrigierte Platine und der Grund für den Dauerrat „V3S statt einfacher V3“. Die **V4** brachte ein stabileres Gehäuse und Verbesserungen beim Ton. Die Platinen **V4a/V4b** ergänzen noch etwas: Der Audioausgang des SI4732 ist ab Werk mit dem ESP32 verbunden, sodass das Radio CW und RTTY selbst dekodiert. Diese Firmware-Funktion läuft auf älteren Platinen ebenfalls, nach einem Ein-Draht-Lötumbau. Keiner dieser Schritte hat verändert, wie gut das Radio empfängt; Charakter des Eingangsteils und Display sind durchweg gleich.',
      },
      { type: 'h2', text: 'Welche solltest du kaufen?' },
      {
        type: 'ul',
        items: [
          '**Neueinstieg:** die **V4** (Platine V4b): aktuelle Revision, kein Löten für die Dekodierfunktionen und die Version, die die meisten Angebote führen. Geprüfte Angebote findest du auf der [Empfängerseite](/gear/ats-mini-radio).',
          '**Kleines Budget:** eine **V3S**: gleicher Empfang und gleiche Firmware für weniger Geld. Du verzichtest auf den Audioabgriff ab Werk und das neuere Gehäuse, sonst auf nichts Wichtiges.',
          '**Finger weg:** von der einfachen **V3** (Akkuentladung), von allem, was als **„V5“** verkauft wird (die Hersteller betrachten die V4 als fertig, V5-Angebote sind also Fälschungen), und von Metallgehäusen ohne Markenaufdruck; Fälscher setzen dort angeblich Platinen der V1-Klasse ein.',
        ],
      },
      { type: 'h2', text: 'Firmware: der große Gleichmacher' },
      {
        type: 'p',
        text: 'Jede Revision hier läuft mit derselben offenen Firmware, und das zählt mehr als die Unterschiede der Platinen. Bluetooth-Steuerung, schnelles direktes Abstimmen und die USB-Fernsteuerung dieser Website kamen mit **Firmware 2.34**, und eine V3S mit dem aktuellen Release hat das alles. Funktionen, die wirklich neuere Hardware brauchen, gibt es kaum, im Grunde nur das lötfreie Dekodieren von CW/RTTY. Details stehen unter [Firmware-Versionen](/guides/firmware-versions), Hinweise zum Kauf im [Empfänger-Ratgeber](/gear/ats-mini-radio). Sobald eines davon auf deinem Tisch liegt, [verbinde es mit dieser App](/guides/connecting-usb-bluetooth); die Bedienung ist identisch.',
      },
    ],
    faqs: [
      {
        q: 'Was ist der Unterschied zwischen ATS Mini V3S und V4?',
        a: 'Der Empfang ist gleich: Beide nutzen den Empfänger SI4732, den Prozessor ESP32-S3 und dasselbe 1,9-Zoll-Display. Die V4 hat ein stabileres Gehäuse und mit einer V4a/V4b-Platine eine Verdrahtung ab Werk, mit der das Radio CW und RTTY ohne Lötumbau dekodiert. Die V3S ist die korrigierte V3-Platine und die übliche günstige Wahl.',
      },
      {
        q: 'Sollte ich die einfache V3 meiden?',
        a: 'Ja, nimm lieber eine V3S. Frühe V3-Platinen hatten die JFET-Antennenstufe an der ungeregelten Akkuleitung und ziehen deshalb auch ausgeschaltet einige Milliampere. Die V3S hat sie auf die geregelte Leitung verlegt und die Entladung behoben.',
      },
      {
        q: 'Gibt es ein ATS Mini V5?',
        a: 'Nein. Die Hersteller betrachten das V4-Design als fertig und haben gesagt, dass kurzfristig keine V5 geplant ist. Jedes Angebot für eine „V5“ solltest du daher als Fälschung behandeln.',
      },
      {
        q: 'Empfängt das ATS Mini V4 DAB?',
        a: 'Nein. Jede Revision nutzt den SI4732, der UKW, AM, Langwelle, Kurzwelle und SSB abdeckt, aber kein DAB. Für DAB brauchst du einen anderen Empfänger, etwa einen RTL-SDR, den diese App ebenfalls unterstützt.',
      },
      {
        q: 'Hat die V4 ein besseres Display oder besseren Empfang?',
        a: 'Nein. Das 1,9-Zoll-Farbdisplay ist bei jeder Revision identisch, und der Grundempfang des SI4732 ist gleich. Angebote, die eine neuere Version mit einem „besseren Display“ bewerben, sind Marketing; die echten Unterschiede sind Gehäuse, Details beim Ton und der Audioabgriff zum Dekodieren.',
      },
      {
        q: 'Laufen alle Versionen mit der neuesten Firmware und mit dieser App?',
        a: 'Ja. V3, V3S, V4 und V4b laufen alle mit derselben offenen Firmware. Mit 2.34 oder neuer bekommt jede Version Bluetooth-Steuerung, schnelles Abstimmen und die USB-Fernsteuerung, die diese App nutzt.',
      },
      {
        q: 'Wie erkenne ich ein gefälschtes ATS Mini?',
        a: 'Echte Geräte im Kunststoffgehäuse tragen den Namen AMNVOLT auf dem Gehäuse. Sei vorsichtig bei Metallgehäusen ohne Markenaufdruck (Fälschungen enthalten angeblich Platinen der V1-Klasse) und bei jedem „V5“-Angebot, denn dieses Produkt gibt es nicht.',
      },
    ],
  },

  'connecting-usb-bluetooth': {
    contentLocale: 'de',
    title: 'ATS Mini verbinden: USB oder Bluetooth',
    description:
      'ATS Mini über USB oder Bluetooth LE mit dem Browser verbinden: die einmalige Einstellung Ad hoc, passende Browser und Hilfe, wenn das Radio nicht auftaucht.',
    summary:
      'USB oder Bluetooth LE, die einmalige Einstellung Ad hoc, unterstützte Browser und welche Verbindung wann besser passt.',
    sourceLabel: 'Radio + App',
    sectionTitle: 'Verbindung und Grundlagen',
    body: [
      {
        type: 'p',
        text: 'ATS Mini Controller spricht auf zwei Wegen mit deinem Radio: über ein USB-Kabel (Web Serial) oder drahtlos über Bluetooth LE (Web Bluetooth). Die Fernsteuerung ist bei beiden dieselbe, Unterschiede gibt es bei Tempo und Tonqualität. Hier steht, was du einmalig am Radio einstellst, welche Browser funktionieren und welche Verbindung sich wofür eignet.',
      },
      { type: 'h2', text: 'Vor dem Verbinden: Ad hoc am Radio einschalten' },
      {
        type: 'p',
        text: 'Öffne am Radio das Menü und stelle den gewünschten Anschluss auf **Ad hoc**: **USB Port → Ad hoc** für das Kabel oder **Bluetooth → Ad hoc** für die drahtlose Verbindung. Ab Firmware 2.34 ist die USB-Fernsteuerung **standardmäßig aus**, der Schritt ist also Pflicht. Ohne ihn ignoriert das Radio die App einfach. Firmware 2.47 und neuer bietet in denselben Menüs auch **CAT TS-2000** und **FM-DX** an: Die sind für andere Programme gedacht, und auch damit ignoriert das Radio die App.',
      },
      {
        type: 'p',
        text: 'Lass die serielle Geschwindigkeit auf dem Standardwert **115200 Baud**. Eine falsche Baudrate macht nichts kaputt, sie füllt nur den Bildschirm mit Zeichensalat. Siehst du nach dem Verbinden Unsinn, prüfe also zuerst die Baudrate.',
      },
      { type: 'h2', text: 'Über USB verbinden' },
      {
        type: 'ol',
        items: [
          'Schließe das Radio mit einem USB-C-Kabel an den Computer an. Es muss ein [Kabel mit Datenleitungen](/gear/accessories) sein, kein reines Ladekabel: Ladekabel sind der häufigste Grund dafür, dass ein Radio nie auftaucht.',
          'Wähle in der App **USB** und klicke auf **Verbinden**.',
          'Wähle dein Radio im Auswahlfenster des Browsers aus und bestätige.',
        ],
      },
      {
        type: 'p',
        text: 'Sobald die Verbindung steht, liest die App den Status des Radios, und du kannst es steuern.',
      },
      { type: 'h2', id: 'radio-not-in-the-list', text: 'Wenn das Radio nicht in der Liste steht' },
      {
        type: 'ul',
        items: [
          '**Das Radio ist aus.** Ein ausgeschaltetes Radio, auch eines, das sein **Off Timer** abgeschaltet hat, hat keinen USB-Port, den der Browser anzeigen könnte. Schalte es ein und klicke noch einmal auf **Verbinden**.',
          '**Das Kabel überträgt keine Daten.** Ein reines Ladekabel versorgt das Radio mit Strom, aber die Liste bleibt leer. Nimm ein [Kabel mit Datenleitungen](/gear/accessories).',
          '**Du suchst nach dem falschen Namen.** Das Radio erscheint selten als „ATS Mini“. Achte auf **USB JTAG/serial debug unit** (so heißt der USB-Port des Chips) oder unter Windows auf einen COM-Port, unter Linux auf einen **ttyACM**-Port und unter macOS auf einen **cu.usbmodem**-Port.',
          '**Der Browser kann keine seriellen USB-Ports anzeigen.** Nimm am Computer Chrome, Edge, Opera oder Firefox ab Version 151. Unter Android braucht USB Chrome 148 oder neuer (siehe **Unterstützte Browser** weiter unten).',
        ],
      },
      {
        type: 'p',
        text: 'Steht das Radio in der Liste, aber die App meldet, dass sich sein Port nicht öffnen ließ, ist das ein anderes Problem: Lies den nächsten Abschnitt.',
      },
      { type: 'h2', id: 'port-will-not-open', text: 'Wenn sich der Port nicht öffnen lässt' },
      {
        type: 'p',
        text: 'Einen seriellen Port kann immer nur einer benutzen. Ist er belegt, zeigt der Browser das Radio zwar an, kann den Port aber nicht öffnen. Prüfe der Reihe nach:',
      },
      {
        type: 'ul',
        items: [
          '**Diese App in einem anderen Tab oder Fenster.** Ist sie dort mit dem Radio verbunden, sagt die App das. Trenne die Verbindung dort oder schließe den Tab.',
          '**Der [Firmware-Installer](/firmware) in einem anderen Tab.** Er behält den Port, solange er arbeitet. Bring den Vorgang dort zu Ende oder schließe den Tab.',
          '**Diese App in einem anderen Browser.** Andere Browser kann die App nicht sehen, deshalb meldet sie nur, dass ein anderes Programm den Port hat. Schließe den Tab im anderen Browser.',
          '**Ein anderes Programm:** ein CAT-, Logbuch- oder FM-DX-Programm, die Arduino IDE oder ein serieller Monitor. Firmware 2.47 und neuer hat für solche Programme die Modi **CAT TS-2000** und **FM-DX**. Schließe das Programm und versuche es noch einmal.',
          '**Unter Linux eine fehlende Berechtigung.** Dein Benutzer braucht Zugriff auf serielle Ports: Füge ihn der Gruppe **dialout** hinzu (unter Arch **uucp**), melde dich ab und wieder an. Ein als Snap oder Flatpak installierter Browser braucht eventuell zusätzlich die Berechtigung seines Pakets für serielle Ports.',
        ],
      },
      {
        type: 'p',
        text: 'Hilft nichts davon, zieh das Radio ab und stecke es wieder ein. In Chrome oder Edge nennt die Seite **chrome://device-log** (in die Adresszeile eintippen) den Fehler, den das Betriebssystem gemeldet hat.',
      },
      { type: 'h2', text: 'Über Bluetooth verbinden' },
      {
        type: 'p',
        text: 'Bluetooth LE braucht **Firmware 2.34 oder neuer**. Stelle am Radio **Bluetooth → Ad hoc** ein, wähle in der App **Bluetooth**, klicke auf **Verbinden** und wähle das Radio im Auswahlfenster aus. Wie bei USB musst du das selbst anklicken, von allein verbindet sich der Browser nicht. Hat dein Radio ältere Firmware oder willst du jeden Schritt sehen, lies [Bluetooth am ATS Mini einschalten (auf Englisch)](/guides/ats-mini-bluetooth-setup).',
      },
      { type: 'h2', text: 'Was soll ich nehmen?' },
      {
        type: 'table',
        columns: ['', 'USB', 'Bluetooth LE'],
        rows: [
          ['Screenshots', 'Schnell (ein, zwei Sekunden)', 'Langsam (etwa 30 Sekunden)'],
          ['Ton', 'Die Stromversorgung über USB kann Störungen auf den Audioausgang des Radios bringen', 'Sauber, weil das Radio mit Akku läuft'],
          ['Am besten für', 'Screenshots, Bearbeiten von Themes, Arbeiten am Schreibtisch', 'Sauberen Ton aus dem 3,5-mm-Ausgang, Betrieb ohne Kabel oder am Handy'],
          ['Firmware', 'Funktioniert auch mit älterer Firmware', 'Braucht 2.34+'],
        ],
      },
      {
        type: 'p',
        text: 'Als Faustregel: **USB**, wenn du schnelle Screenshots willst oder Themes bearbeitest, **Bluetooth**, wenn du mit Akku und sauberem Ton hören willst.',
      },
      { type: 'h2', text: 'Unterstützte Browser' },
      {
        type: 'p',
        text: 'Die App braucht die Schnittstellen Web Serial oder Web Bluetooth. Sie läuft deshalb in **Chrome, Edge oder Opera** am Computer (USB und Bluetooth), in **Firefox 151** (Mai 2026) oder neuer am Computer (nur USB) und in **Chrome unter Android**. Firefox fragt beim ersten Mal, ob die Website serielle Ports benutzen darf. Unter Android funktioniert Bluetooth; USB braucht Chrome 148 oder neuer und eine USB-OTG-Verbindung und wurde mit dem Radio noch nicht getestet. Safari unterstützt keine der beiden Schnittstellen. Kann dein Browser keine Verbindung aufbauen, zeigt die App einen Hinweis. Außerdem muss die Seite sicher übertragen werden (HTTPS), was hier schon der Fall ist.',
      },
      {
        type: 'note',
        text: 'Bei bestehender Verbindung kannst du nicht zwischen USB und Bluetooth wechseln. Trenne zuerst die Verbindung und wähle dann die andere Art.',
      },
      { type: 'h2', text: 'Die eigene Webseite des Radios: ats-mini.local' },
      {
        type: 'p',
        text: 'Unabhängig von dieser App kann die offizielle Firmware eine eigene kleine Weboberfläche über WLAN bereitstellen. Stelle **Settings → Wi-Fi** auf einen Modus mit eigenem Netz (Access Point) oder auf Verbinden (das Radio nutzt nur 2,4 GHz). Öffne dann im selben Netz **http://ats-mini.local** im Browser, oder **http://10.1.1.1**, wenn du dich mit dem eigenen Netz des Radios, **ATS-Mini**, verbunden hast. Firmware 2.46 und älter antwortet stattdessen unter **http://atsmini.local**. Ab 2.47 kannst du den Empfänger auf dieser Webseite unter **Config → Connectivity** umbenennen; der neue Name gilt für sein WLAN, für Bluetooth und für die Adresse (Kleinbuchstaben, Leerzeichen werden zu Bindestrichen). Die Weboberfläche gibt es seit Firmware 2.27, mit den Seiten Status, Memory, Wi-Fi, Config, Patches und Update. In den Modi **Off** und **Sync Only** ist sie abgeschaltet.',
      },
      {
        type: 'note',
        text: 'Das eigene Netz des Radios, **ATS-Mini**, hat kein Passwort, und seine Webseite verlangt keine Anmeldung, bis du eine einrichtest. Wer in Reichweite ist und sich verbindet oder die Seite auf anderem Weg erreicht, kann die im Radio gespeicherten WLAN-Passwörter lesen, die Einstellungen ändern oder die Firmware austauschen. Lege auf der Seite **Wi-Fi** Benutzername und Passwort fest und stelle danach **Settings → Wi-Fi** auf **Connect**, das schaltet das eigene Netz des Radios ab. Auch mit Anmeldung läuft die Seite über unverschlüsseltes HTTP: Öffne sie nur in einem Netz, dem du vertraust, und mach sie nie aus dem Internet erreichbar.',
      },
      {
        type: 'note',
        text: 'Das Handbuch der Firmware rät davon ab, WLAN und Bluetooth gleichzeitig zu benutzen, weil das Radio instabil werden kann. Schalte WLAN aus, bevor du das Radio über Bluetooth steuerst.',
      },
      {
        type: 'p',
        text: 'Neu hier? Fang mit [Über die App & FAQ](/about) an. Was die Werte bedeuten, die das Radio nach dem Verbinden meldet, steht unter [Das Statusfeld lesen (auf Englisch)](/guides/reading-the-status-panel).',
      },
      {
        type: 'p',
        text: 'Du hast stattdessen einen RTL-SDR-Stick? Der verbindet sich über WebUSB, nicht über Web Serial oder Bluetooth; siehe [Erste Schritte mit einem RTL-SDR (auf Englisch)](/guides/rtl-sdr-getting-started). Wie du zwischen den beiden Empfängerarten wechselst, steht unter [Zwischen ATS Mini und RTL-SDR wechseln (auf Englisch)](/guides/switching-ats-mini-rtl-sdr).',
      },
    ],
  },

  'best-antenna-for-ats-mini': {
    contentLocale: 'de',
    title: 'Die beste Antenne für das ATS Mini',
    description:
      'Welche Antenne für das ATS Mini? Empfehlungen für Wohnung, Reise, Balkon und Garten, dazu das Gegengewicht, das fast nichts kostet und auf Kurzwelle viel bringt.',
    summary:
      'Die passende Antenne für Wohnung, Reise, Balkon oder Garten, und warum ein Draht als Gegengewicht fürs Geld die meisten davon schlägt.',
    sourceLabel: 'Kaufberatung',
    sectionTitle: 'Auswahl und Kauf',
    body: [
      {
        type: 'p',
        text: 'Für UKW und einen starken Mittelwellensender in der Nähe reicht die mitgelieferte Teleskopantenne wirklich aus. Auf Kurzwelle kämpft sie gegen die Physik: Eine Viertelwellenlänge bei 6 MHz sind rund zwölf Meter, eine 60 cm lange Antenne ist da nur ein winziger kapazitiver Stummel. Die gute Nachricht: Das ATS Mini ist genau dafür gebaut. Sein Antenneneingang ist bewusst **hochohmig** und auf eine kurze Stabantenne ausgelegt, nicht auf eine 50-Ohm-Koaxleitung. Und die besten Verbesserungen sind billig. Diese Seite ordnet jeder Situation eine Antenne zu; Details und Links zu den Angeboten stehen im [Antennenkatalog](/gear/antennas).',
      },
      { type: 'h2', text: 'Die kurze Antwort, nach Situation' },
      {
        type: 'table',
        columns: ['Deine Situation', 'Beste Wahl', 'Warum'],
        rows: [
          [
            'Wohnung oder Innenraum, MW + KW, elektrische Störungen in der Umgebung',
            '[Passive Loop YouLoop](/gear/antennas) + Draht als Gegengewicht',
            'Eine passive Loop ist störarm und hat eine Richtwirkung: Dreh sie so, dass die Störungen von Ladegeräten und Routern ausgeblendet werden. Sie kann das Radio nicht übersteuern und braucht keinen Strom.',
          ],
          [
            'Unterwegs: kleines Gepäck, Hören im Park oder Hotel',
            '[Drahtantenne auf der Rolle](/gear/antennas), an die Teleskopantenne geklemmt, + Gegengewicht',
            'Der aufrollbare Draht ist flach verpackt und wird für schnell mehr Signal an die ausgezogene Teleskopantenne geklemmt. Nimm die Krokodilklemme, nicht den 3,5-mm-Stecker: Diese Buchse am Radio ist der Audioausgang.',
          ],
          [
            'Ernsthaftes KW-DX für wenig Geld, mit Garten oder Hof',
            '[9:1-Unun + Langdraht](/gear/antennas)',
            'Ein endgespeister Draht an einem 9:1-Übertrager ist die klassische günstige Außenantenne: weniger Störungen und mehr Signal als jede Stabantenne. Übertreib es nicht mit der Länge, lange Drähte übersteuern dieses Radio.',
          ],
          [
            'Balkon oder Dach, kein Platz für Draht',
            '[Aktive Loop MLA-30+](/gear/antennas)',
            'Eine aktive Empfangsloop drückt Störungen in der Stadt, wie es Loops eben tun, und passt an ein Geländer. Sie wird per USB über ihre Fernspeisung (Bias-T) versorgt und gehört eigentlich nach draußen.',
          ],
          [
            'Sehr wenig Platz, LW/MW/KW, störarme Umgebung',
            '[Aktivantenne Mini Whip](/gear/antennas)',
            'Die klassische E-Feld-Sonde leistet weit mehr, als ihre Größe vermuten lässt, verstärkt aber auch lokale Störungen. Am besten arbeitet sie weit weg von der Haushaltselektronik, mit Fernspeisung über das Koaxkabel.',
          ],
          [
            'Vor allem besseres UKW (und starke MW-Sender)',
            '[Längere Teleskopantenne](/gear/antennas)',
            'Bei 100 MHz kommt eine längere Stabantenne in die Nähe einer resonanten Viertelwelle, auf UKW lohnt sich die Länge also wirklich. Auf Kurzwelle hilft sie viel weniger als ein Gegengewicht.',
          ],
          [
            'CB (27 MHz) und die oberen Kurzwellenbänder, draußen',
            '[27-MHz-CB-Antenne](/gear/antennas)',
            'Ein resonanter Strahler für 11 Meter, keine Breitbandantenne. Als größere Außenantenne hört sie die oberen KW-Bänder aber besser als die mitgelieferte.',
          ],
          [
            'So wenig Geld wie möglich ausgeben',
            '[Gegengewicht / Massedraht](/gear/antennas)',
            'Ein paar Meter Draht, an die Masse des Radios geklemmt, heben Signal und SNR auf Kurzwelle stärker als eine längere Stabantenne. Auf dieser Seite bekommst du nirgends mehr fürs Geld.',
          ],
        ],
      },
      { type: 'h2', text: 'So wählst du aus: drei Fragen' },
      {
        type: 'ol',
        items: [
          '**Wo hörst du?** Drinnen begrenzen dich meist lokale elektrische Störungen, nicht die Signalstärke, und störarme Antennen mit Richtwirkung (Loops) gewinnen. Draußen zählt die schiere Größe, und Draht schlägt fürs Geld alles andere.',
          '**Welche Bänder?** Auf UKW lohnt sich eine längere Stabantenne. Auf Mittelwelle und den unteren KW-Bändern hilft eine Loop oder ein Bezug zur Masse. Auf der gesamten Kurzwelle bringt Draht im Freien oder eine Aktivantenne am meisten.',
          '**Wie viel Platz und Aufwand?** Ein Gegengewicht macht gar keine Mühe. Eine Loop hängt an der Gardinenstange. Ein Langdraht braucht einen Platz zum Spannen und etwas Schutz gegen Wetter.',
        ],
      },
      { type: 'h2', text: 'Stab, Draht, Loop oder aktiv' },
      {
        type: 'p',
        text: 'Eine **Stabantenne** ist bequem und braucht nichts weiter; auf UKW kann sie richtig gut sein, auf Kurzwelle bleibt sie immer ein Kompromiss. Ein **Draht** fängt fürs Geld das meiste Signal ein und hat draußen, weg vom Haus, die wenigsten Störungen; mit einem 9:1-Übertrager ist er der klassische nächste Schritt. Eine **passive Loop** tauscht Signalstärke gegen Störarmut und Richtwirkung, und genau diesen Tausch willst du in Innenräumen. Eine **Aktivantenne** (Mini Whip, aktive Stabantenne, MLA-30+) setzt einen Verstärker hinter ein kleines Element: mehr Signal auf wenig Platz, aber auch mehr Risiko. Alle brauchen Gleichstrom über das Koaxkabel, und alle können den bescheidenen Eingang des SI4732 übersteuern, sodass Geistersignale quer über die Bänder auftauchen. Passiert das, greif zuerst zu [Abschwächer und AGC (auf Englisch)](/guides/gain-agc-attenuator) des Radios.',
      },
      { type: 'h2', text: 'Das Gegengewicht: die Verbesserung, die fast nichts kostet' },
      {
        type: 'p',
        text: 'Die Teleskopantenne arbeitet gegen einen Massebezug, und bei einem Taschenradio sind das normalerweise **deine Hand und dein Körper**. Deshalb klingt das Radio im Ständer oft schlechter als in der Hand. Klemme ein paar Meter gewöhnlichen isolierten Draht an die Masse des Radios und lass ihn auf dem Boden liegen: Signal und SNR steigen auf den unteren Bändern stärker, als es jede Verlängerung der Antenne schafft. Masse ist das äußere Metall der SMA-Buchse, in die die Antenne geschraubt wird, oder die gerändelte Mutter am Fuß der Antenne; dort hält ein Kabel mit zwei Krokodilklemmen. Nicht der Stab selbst: Draht am Stab verlängert die Antenne, und das ist ein anderer Trick. Das andere Ende bleibt lose und wird nirgends angeschlossen. Egal, welche Hauptantenne du aus der Tabelle nimmst: Das Gegengewicht gehört dazu.',
      },
      { type: 'h2', text: 'Achte auf den Stecker' },
      {
        type: 'p',
        text: 'Die Buchse am Radio ist **SMA female**. Alles, was du anschraubst, muss also in einem **SMA male** enden, dem Stecker mit dem kleinen Stift in der Mitte. Vorsicht bei RP-SMA: Er sieht genauso aus, hat aber Stift und Buchse vertauscht und passt nicht. Antennen mit BNC-, PL-259- oder TV-Stecker brauchen einen einzigen Adapter; welchen, und wie du die typischen Fehler vermeidest, steht unter [Adapter](/gear/adapters).',
      },
      {
        type: 'note',
        text: 'Zieh eine externe Antenne bei Gewitter ab und auch dann, wenn du nicht hörst. Eine statische Entladung über die Buchse kann den Eingang eines tragbaren Radios unbemerkt taub machen. Was eine neue Antenne wirklich bringt, siehst du an RSSI und vor allem SNR im [Statusfeld (auf Englisch)](/guides/reading-the-status-panel), oder du fährst ein Band vorher und nachher mit dem [Spektrum-Scanner (auf Englisch)](/guides/spectrum-scanner) ab.',
      },
    ],
    faqs: [
      {
        q: 'Welche Antenne ist insgesamt die beste für das ATS Mini?',
        a: 'Die eine beste gibt es nicht, es kommt darauf an, wo du hörst. In einer Wohnung mit vielen Störungen ist eine passive Loop wie die YouLoop zusammen mit einem Draht als Gegengewicht die stärkste Kombination. Mit Platz im Freien schlägt ein endgespeister Langdraht an einem 9:1-Übertrager fürs Geld alles andere. Willst du nur besseres UKW, reicht eine längere Teleskopantenne.',
      },
      {
        q: 'Brauche ich eine Antenne mit Verstärker (Aktivantenne)?',
        a: 'Nur wenn für Draht und Loop kein Platz ist. Aktivantennen wie Mini Whip oder MLA-30+ holen viel Signal aus einem kleinen Element, brauchen aber Gleichstrom über das Koaxkabel und können den Eingang des ATS Mini übersteuern, was Geistersignale erzeugt. Probiere zuerst ein Gegengewicht und eine passive Loop; beide sind billiger und können nichts übersteuern.',
      },
      {
        q: 'Kann ich eine Antenne in die 3,5-mm-Buchse stecken?',
        a: 'Nein. Die 3,5-mm-Buchse am ATS Mini ist der Kopfhörerausgang, kein Antenneneingang. Externe Antennen kommen an die SMA-Buchse, und Drahtantennen wie die auf der Rolle werden mit ihrer Krokodilklemme an die Teleskopantenne geklemmt.',
      },
      {
        q: 'Warum klingt das Radio in der Hand besser als im Ständer?',
        a: 'Die Teleskopantenne nutzt deinen Körper als Massebezug, in der Hand wird die Antenne also praktisch größer. Ein Draht als Gegengewicht an der Masse des Radios stellt diesen Effekt im Ständer wieder her und übertrifft ihn meist.',
      },
      {
        q: 'Welchen Anschluss hat die Antennenbuchse des ATS Mini?',
        a: 'Eine SMA-female-Buchse. Antenne oder Adapter müssen also in einem SMA-male-Stecker enden, dem mit dem kleinen Stift in der Mitte. RP-SMA sieht gleich aus, hat aber Stift und Buchse vertauscht und passt nicht.',
      },
    ],
  },

  'installing-firmware': {
    contentLocale: 'de',
    title: 'Firmware auf dem ATS Mini V3 und V4 installieren',
    description:
      'Welchen Firmware-Build dein ATS Mini V3 oder V4 braucht, wie du OSPI von QSPI unterscheidest und vier Wege zum Flashen, angefangen beim Installer dieser Website.',
    summary:
      'Die drei Builds, woran du erkennst, welchen deine Platine braucht, die Flash-Adressen und vier Wege zum Schreiben.',
    sourceLabel: 'Radio + App',
    sectionTitle: 'Firmware und Wiederherstellung',
    body: [
      {
        type: 'p',
        text: 'Zu jedem Release der ATS-Mini-Firmware gehören drei Archive, und nur eines davon gehört auf dein Radio. In den Abbildern selbst steht nirgends, welches welches ist. Das richtige auszusuchen ist deshalb der Teil, auf den es ankommt; das Schreiben ist die leichtere Hälfte. Der [Firmware-Installer](/firmware) auf dieser Website liest die Antwort vom Chip ab und lehnt ein unpassendes Archiv ab, solange du dich nicht bewusst darüber hinwegsetzt. Diese Seite erklärt, was er prüft und wie du dasselbe von Hand machst.',
      },
      { type: 'h2', text: 'Drei Archive, eines davon ist deins' },
      {
        type: 'p',
        text: 'Ein Release enthält ein `ospi`-Archiv, ein `qspi`-Archiv und ein `lilygo-t-embed`-Archiv. Jedes wird in einen einzigen Ordner namens `ats-mini-v<version>-<variant>` entpackt, zum Beispiel `ats-mini-v2.38-ospi`. **Dieser Ordnername ist der einzige verlässliche Hinweis darauf, was drin ist.**',
      },
      {
        type: 'p',
        text: 'Anders geht es nicht, denn die Abbilder unterscheiden sich kaum. Bootloader und Partitionstabelle sind **in allen drei Archiven Byte für Byte gleich**, hier per Prüfsumme bestätigt. Nur `ats-mini.ino.bin`, das Abbild der Anwendung, ändert sich, und zwar um rund 2 kB Konfiguration des PSRAM-Treibers. Mehr unterscheidet die Builds nicht. Deshalb lässt sich eine lose `.bin` ohne ihren Ordner nie mehr der Hardware zuordnen, für die sie gedacht war.',
      },
      {
        type: 'note',
        text: 'Das Archiv `lilygo-t-embed` ist **keine** dritte PSRAM-Variante. Es ist für das LILYGO T-Embed SI4732 gebaut, einen anderen Empfänger. Das Firmware-Projekt warnt selbst, dass es ein ATS Mini beschädigen kann. Behandle das Archiv also so, als gehöre es zum Radio von jemand anderem.',
      },
      { type: 'h2', text: 'OSPI oder QSPI: So unterscheidest du sie' },
      {
        type: 'p',
        text: 'Die beiden ATS-Mini-Builds unterscheiden sich nur darin, wie das PSRAM des ESP32-S3-Moduls angebunden ist: **Octal (OSPI), 8 MB**, oder **Quad (QSPI), 2 MB**. Sonst gleiche Platine, gleicher Radiochip, gleiches Display, und von außen verrät nichts den Unterschied. Die Frage kommt so oft, dass es im Firmware-Projekt eine Diskussion mit dem Titel „OSPI vs QSPI: How can I see what I have?“ gibt.',
      },
      {
        type: 'p',
        text: 'Der [Installer](/firmware) erledigt das in seinem zweiten Schritt: Er liest die PSRAM-Kapazität aus der eFuse des Chips und nennt den Build, den die Platine braucht. Von Hand geht es mit `esptool flash-id` (`flash_id` bei esptool 4.x) und der Zeile `Features:`. **8 MB bedeutet OSPI, 2 MB bedeutet QSPI.** Die erste Zuordnung stammt vom Maintainer der Firmware, aus Diskussion #174 des Projekts: „Embedded PSRAM 8MB … is only available via OSPI“. Die zweite wurde beim Schreiben dieser Seite an einem QSPI-Radio geprüft: Kapazitätscode 2, gemeldet als `Embedded PSRAM 2MB`. Lies die **Kapazität** ab, nie den Hersteller: Dieselbe Herstellerangabe (`AP_3v3`) taucht bei 8-MB- und bei 2-MB-Bausteinen auf und sagt nichts darüber, welchen Build du brauchst.',
      },
      {
        type: 'p',
        text: 'Es gibt noch eine dritte Prüfung, aber erst hinterher: Auf einem Radio, das schon startet, zeigt **Menu → Settings → About** einen PSRAM-Wert. Er ist ungleich null, wenn der laufende Build zur Hardware passt. Das bestätigt dir, dass du richtig lagst, hilft aber nicht bei der Auswahl, weil dafür schon eine funktionierende Firmware laufen muss.',
      },
      { type: 'h2', text: 'Installieren mit dieser Website' },
      {
        type: 'p',
        text: 'Der [Firmware-Installer](/firmware) schreibt aus dem Browser über das USB-Kabel auf das Radio, ohne dass du etwas installieren musst. Er braucht denselben Browser wie der Controller über USB und ein **USB-C-Kabel mit Datenleitungen**, siehe [ATS Mini verbinden](/guides/connecting-usb-bluetooth). Fünf Schritte:',
      },
      {
        type: 'ol',
        items: [
          '**Über USB verbinden.** Du wählst den Port des Radios im Auswahlfenster des Browsers. Ist der Controller schon über USB verbunden, wird diese Verbindung geschlossen und der Port übergeben.',
          '**Hardware bestimmen.** Die App liest den Chip und seine PSRAM-Kapazität und nennt den Build, den diese Platine braucht. Von diesem Schritt hängt alles Weitere ab.',
          '**Passende Version herunterladen.** Ein Klick holt den neuesten offiziellen Build für deine Platine, prüft ihn gegen die SHA-256-Prüfsumme, die das Projekt veröffentlicht, und lädt ihn. Ältere Versionen und der Download von Hand stehen im selben Schritt.',
          '**Abbild laden und prüfen.** Hast du den Knopf in Schritt 3 benutzt, ist das schon erledigt; sonst zieh das Archiv hierher. Die App liest Version und Variante aus dem Ordnernamen und vergleicht sie mit dem Ergebnis aus Schritt 2. Passt es nicht, wird es abgelehnt, solange du dich nicht bewusst darüber hinwegsetzt.',
          '**Erst sichern, dann schreiben.** Lies zuerst eine Kopie des aktuellen Flash-Speichers aus, wähle drei Dateien oder das zusammengeführte Abbild, bestätige das Risiko und schreibe.',
        ],
      },
      {
        type: 'p',
        text: 'Das Archiv wird im Browser gelesen und nirgendwohin hochgeladen. Über Bluetooth geht nichts davon: Der Bootloader des ESP32-S3 ist nur über die serielle USB-Verbindung erreichbar, das Radio muss also am Kabel hängen.',
      },
      { type: 'h2', text: 'Zwei Dinge, sobald das Schreiben fertig ist' },
      {
        type: 'p',
        text: 'Beide sind Pflicht, und wer das zweite auslässt, hat scheinbar einen misslungenen Flash vor sich: Das Radio läuft, aber die App findet es nicht.',
      },
      {
        type: 'ol',
        items: [
          '**Schalte das Radio aus und wieder ein.** Der Installer fordert den Chip nach dem Schreiben auf, neu zu starten. Diese Aufforderung läuft aber über eine Steuerleitung, die auf der Platine verdrahtet sein muss, und das ist nicht bei jeder so. Fehlt sie, gilt die Aufforderung trotzdem als erfolgreich, und das Radio bleibt einfach im Flash-Modus, bis du es ausschaltest. Ein dunkler Bildschirm nach dem Schreiben heißt nicht, dass es fehlgeschlagen ist.',
          '**Stelle am Radio wieder USB Port → Ad hoc ein.** Ab Firmware 2.34 ist die USB-Fernsteuerung standardmäßig aus. Das zusammengeführte Abbild löscht diese Einstellung immer, die drei einzelnen Dateien können es. Solange sie aus ist, ignoriert das Radio die App vollständig, siehe [ATS Mini verbinden](/guides/connecting-usb-bluetooth).',
        ],
      },
      {
        type: 'note',
        text: 'Beides ist beim Schreiben dieser Seite an einem echten Radio passiert, dessen Platine keine verdrahtete Reset-Leitung hat.',
      },
      { type: 'h2', text: 'Was wohin gehört' },
      {
        type: 'p',
        text: 'Ein Archiv enthält eine `CHANGELOG.md` und vier Abbilder. Du schreibst **entweder** die ersten drei an ihre jeweilige Adresse **oder** nur das vierte, nie beides.',
      },
      {
        type: 'table',
        columns: ['Datei', 'Flash-Adresse', 'Was es ist'],
        rows: [
          ['`ats-mini.ino.bootloader.bin`', '`0x0`', 'Der Bootloader'],
          ['`ats-mini.ino.partitions.bin`', '`0x8000`', 'Die Partitionstabelle'],
          ['`ats-mini.ino.bin`', '`0x10000`', 'Die Firmware selbst'],
          ['`ats-mini.ino.merged.bin`', '`0x0`', 'Die drei oben, in einem Abbild zusammengefasst'],
        ],
      },
      {
        type: 'p',
        text: 'Dabei geht es nicht nur um Bequemlichkeit. Das zusammengeführte Abbild ist **8 MB** groß, und etwa **6,3 MB davon sind Füllbytes**; die eigentlichen Daten machen rund 1,7 MB aus. Es überschreibt den gesamten Flash-Speicher, auch den Bereich mit den Einstellungen des Radios, und **setzt sie deshalb immer zurück**. Die drei einzelnen Dateien übertragen nur die eigentlichen Daten, rund 1,7 MB, und lassen alles außerhalb dieser drei Bereiche in Ruhe. **Deine Einstellungen bleiben dann meist erhalten.**',
      },
      {
        type: 'note',
        text: '„Meist“ ist das ehrliche Wort, und das Firmware-Projekt sieht es genauso: Laut seiner Dokumentation **können** die Einstellungen des Empfängers bei manchen Versionen auch auf dem Weg mit drei Dateien zurückgesetzt werden. Sieh erhaltene Einstellungen als Glücksfall, nicht als Garantie, und schreib dir auf, was du ungern neu eingeben würdest.',
      },
      { type: 'h2', text: 'Ohne diese Website' },
      {
        type: 'p',
        text: 'Das Firmware-Projekt beschreibt selbst drei Wege, und alle drei wollen dieselben Dateien an denselben Adressen. Nimm einen davon, wenn du lieber mit dem Werkzeug der Firmware-Autoren arbeitest, und einen der letzten beiden, wenn dein Browser gar kein Web Serial hat.',
      },
      {
        type: 'dl',
        items: [
          {
            term: 'esptool-js, im Browser',
            desc: 'Der Web-Flasher von Espressif selbst, unter `espressif.github.io/esptool-js`. Verbinden, die Dateien mit ihren Adressen hinzufügen, **Program** drücken und im Protokoll auf `Leaving... Hard resetting via RTS pin...` warten. Für Windows, macOS und Linux; braucht wie diese Website einen Browser mit Web Serial.',
          },
          {
            term: 'Flash Download Tool, unter Windows',
            desc: 'Das Desktop-Programm von Espressif. Chip Type **ESP32-S3**, WorkMode **Develop**, LoadMode **UART**; Dateien hinzufügen, das Häkchen vor jeder setzen, COM-Port einstellen, **START** drücken. Fertig ist es, wenn im Protokoll `is stub and send flash finish` steht.',
          },
          {
            term: 'esptool.py, auf der Kommandozeile',
            desc: 'Ein einziger Befehl mit `--chip esp32s3` und `--baud 921600`, dahinter Adressen und Dateinamen. Die genaue Zeile steht in der Firmware-Dokumentation, für die drei Dateien und für das zusammengeführte Abbild.',
          },
        ],
      },
      {
        type: 'p',
        text: 'Egal, welchen Weg du nimmst: Schalte das Radio danach aus und wieder ein und sieh unter **Menu → Settings → About** nach der Version und nach dem PSRAM-Wert, der nicht null sein darf.',
      },
      { type: 'h2', text: 'Bevor du irgendetwas schreibst' },
      {
        type: 'ul',
        items: [
          '**Mach eine Sicherung.** Sie ist der einzige Weg zurück zur jetzigen Firmware, und du kannst sie nur anlegen, solange das Radio noch läuft. Mehr dazu unter [Firmware sichern und wiederherstellen (auf Englisch)](/guides/firmware-backup-recovery).',
          '**Nimm ein Datenkabel und sorge für durchgehende Stromversorgung.** Ein abgebrochener Schreibvorgang macht aus fünf Minuten Arbeit eine Rettungsaktion.',
          '**Such die Tasten BOOT und RESET auf der Platine,** und zwar vorher, nicht hinterher. Mit ihnen bringst du das Radio mit zwei Tasten in den Flash-Modus, ohne sie wird es deutlich umständlicher.',
          '**Schreibe das T-Embed-Archiv nicht** auf ein ATS Mini.',
        ],
      },
      {
        type: 'p',
        text: 'Was dir eine neue Version tatsächlich bringt, steht unter [Firmware-Versionen](/guides/firmware-versions): die Grenze 2.34 für Bluetooth und schnelles Abstimmen, und der CB-Bereich, der dabei **schmaler** wird. Denkst du über etwas anderes als die offizielle Firmware nach, fang bei [Alternative Firmware (auf Englisch)](/guides/alternative-firmware) an.',
      },
    ],
    faqs: [
      {
        q: 'Woher weiß ich, ob mein ATS Mini die OSPI- oder die QSPI-Firmware braucht?',
        a: 'Das hängt vom PSRAM des ESP32-S3-Moduls ab. 8 MB bedeutet den OSPI-Build, 2 MB den QSPI-Build; beides wurde an echten Radios geprüft. Lies die Kapazität ab, nicht den Hersteller, denn dieselbe Herstellerangabe kommt bei beiden Größen vor. Der Installer auf dieser Website liest die Kapazität vom Chip und sagt dir, welcher Build dazu passt. Von Hand: esptool flash-id ausführen, bei esptool 4.x flash_id, und die Zeile Features lesen. Auf einem Radio, das schon startet, zeigt Menu → Settings → About einen PSRAM-Wert ungleich null, wenn der laufende Build zur Hardware passt.',
      },
      {
        q: 'Kann ich einer .bin-Datei ansehen, für welche Variante sie ist?',
        a: 'Nein. Bootloader und Partitionstabelle sind in allen drei Archiven Byte für Byte gleich, und das Abbild der Anwendung unterscheidet sich nur um etwa 2 kB PSRAM-Konfiguration. Der Name des Ordners im Archiv, etwa ats-mini-v2.38-ospi, ist der einzige verlässliche Hinweis. Eine lose .bin ohne diesen Ordner kann deshalb kein Werkzeug gegen deine Hardware prüfen.',
      },
      {
        q: 'Löscht neue Firmware meine Speicherplätze und Einstellungen?',
        a: 'Das zusammengeführte Abbild immer: Es überschreibt den gesamten Flash-Speicher, auch den Bereich mit den Einstellungen. Die drei einzelnen Dateien übertragen nur Bootloader, Partitionstabelle und Firmware, die Einstellungen bleiben also meist erhalten. Laut Firmware-Dokumentation können sie bei manchen Versionen trotzdem zurückgesetzt werden, es ist also wahrscheinlich, aber nicht sicher.',
      },
      {
        q: 'Wie lauten die Flash-Adressen für die ATS-Mini-Firmware?',
        a: 'Der Bootloader kommt an 0x0, die Partitionstabelle an 0x8000 und die Firmware selbst an 0x10000. Offizielle Archive enthalten außerdem boot_app0.bin für 0xe000. Damit startet das Radio die gerade geschriebene Firmware auch dann, wenn es nach einem früheren Update über WLAN den anderen Anwendungsbereich starten würde; der Installer schreibt sie mit den drei Dateien. Das zusammengeführte Abbild, das alle drei enthält, kommt allein an 0x0. Du schreibst entweder die drei einzelnen Dateien oder das zusammengeführte Abbild, nie beides.',
      },
      {
        q: 'Wofür ist das Archiv lilygo-t-embed?',
        a: 'Für das LILYGO T-Embed SI4732, einen anderen Empfänger und keine dritte PSRAM-Variante des ATS Mini. Das Firmware-Projekt warnt, dass es ein ATS Mini beschädigen kann, also gehört es dort nie drauf.',
      },
      {
        q: 'Muss ich etwas installieren, um ein ATS Mini zu flashen?',
        a: 'Nein. Der Installer auf dieser Website und esptool-js von Espressif laufen beide im Browser über das USB-Kabel, ganz ohne Installation. Für den Desktop gibt es Alternativen, das Flash Download Tool unter Windows und esptool.py auf der Kommandozeile; sie schreiben genau dieselben Dateien an genau dieselben Adressen.',
      },
    ],
  },

  'installing-berndt-firmware': {
    contentLocale: 'de',
    title: 'Die Firmware von H. J. Berndt installieren',
    description:
      'ATS-Mini-Firmware von H. J. Berndt: woher sie kommt, was du herunterlädst, wie du sie flashst, was in dieser App dann fehlt und wie du zur offiziellen zurückkommst.',
    summary:
      'Ein eigenständiges Projekt, kein Fork: was du herunterlädst, wie es geschrieben wird und wie du zurückkommst.',
    sourceLabel: 'Nachschlagen',
    sectionTitle: 'Firmware und Wiederherstellung',
    body: [
      {
        type: 'p',
        text: 'Die Firmware von H. J. Berndt (hjberndt.de) läuft auf derselben Hardware wie die offizielle und hat sonst fast nichts mit ihr gemeinsam. Sie ist ein **eigenständiges Projekt, kein Fork**, mit eigener Konsole, eigenem Befehlssatz und ganz ohne Statuszeile. Deshalb bleibt mit ihr das meiste in dieser App stumm. Was den Wechsel übersteht, steht unter [Alternative Firmware (auf Englisch)](/guides/alternative-firmware). Hier geht es darum, wie du sie aufspielst und wieder loswirst.',
      },
      { type: 'h2', text: 'Was du herunterlädst' },
      {
        type: 'p',
        text: 'Die Firmware liegt auf der Seite des Autors, nicht auf GitHub, und zwar in zwei Downloads: ein Build **mit** Bluetooth LE und einer **ohne**. Jeder ist ein ZIP mit einer einzigen `.bin`, und das ist alles: keine Änderungsliste, keine Versionsdatei, keine einzelnen Abbilder.',
      },
      {
        type: 'p',
        text: 'Diese eine Datei ist ein **vollständiges Abbild**: Bootloader an `0x0`, Partitionstabelle an `0x8000` und Firmware an `0x10000`, alles in einem, genau so aufgebaut wie die zusammengeführte Datei der offiziellen Firmware. Ein hier ausgelesenes Exemplar bestätigt das. Sie wird also als eine Datei an `0x0` geschrieben, eine Variante mit drei Dateien gibt es nicht. Weil sie bei `0x0` beginnt, überschreibt sie auch den kleinen Bereich, in dem die offizielle Firmware ihre Einstellungen ablegt; die überleben den Wechsel nicht. Sie ist viel kleiner als das offizielle zusammengeführte Abbild, etwa ein Dreiviertel-Megabyte statt 8 MB, weil sie keine Füllbytes enthält. Das Schreiben geht deshalb schnell.',
      },
      {
        type: 'p',
        text: 'Eine einzige Datei deckt **beide PSRAM-Typen** ab. Nach den Notizen des Autors bleibt es bewusst bei einem Build ohne Unterscheidung zwischen OSPI und QSPI, und er beschreibt, wie er dafür Speicher einspart. Die Frage nach der Variante, um die sich bei der offiziellen Firmware alles dreht, stellt sich hier also gar nicht. Es gibt nichts zu prüfen und damit auch nichts, was man dabei falsch machen könnte.',
      },
      {
        type: 'note',
        text: 'Der Autor nennt seine Seite ein Entwicklungstagebuch, kein Handbuch, und sagt, dass sich die Firmware laufend ändert. Es gibt keine Versionsnummern zum Vergleichen und keine Versionshinweise: Du bekommst, was am Tag deines Downloads in der Datei war. Heb das ZIP auf, das du geflasht hast, wenn du später dorthin zurückwillst.',
      },
      { type: 'h2', text: 'Wofür sie geschrieben wurde' },
      {
        type: 'p',
        text: 'Lies das, bevor du dich entscheidest. Der Autor entwickelt und testet auf **ATS-Mini V1/V3** mit eigenen Umbauten, einer Drahtbrücke für den RTTY/CW-Dekoder und einem I2S-Mikrofon für die neueren Dekoder. Er sagt offen, dass er nie eine V4 zur Verfügung hatte, und macht deshalb zu dieser Revision keine Aussagen. Die Firmware zielt auf die offene V1-Hardware und dazu kompatible Platinen.',
      },
      {
        type: 'p',
        text: 'Vor dem Bluetooth-Build warnt der Autor selbst: sehr wenig freier Speicher ohne PSRAM, ein Ringpuffer von nur 2000 Zeichen, kein I2S daneben und der Hinweis, dass er ihn wohl nicht weiterentwickelt. Er beschreibt ihn als Notlösung für Radios mit defektem Drehgeber. Das passt zu dem, was dieses Projekt von der anderen Seite aus gesehen hat: In einer kompletten Bluetooth-Sitzung mit dem Radio hier kam kein einziges Byte zurück.',
      },
      { type: 'h2', text: 'Schreiben' },
      {
        type: 'p',
        text: 'Das Schreiben selbst ist unspektakulär: ein vollständiges Abbild an `0x0`. Jedes Werkzeug aus [Firmware installieren](/guides/installing-firmware) kann das, und der [Installer](/firmware) auf dieser Website auch.',
      },
      {
        type: 'ol',
        items: [
          'Entpacke das ZIP, sodass du die `.bin` einzeln hast.',
          'Führe im Installer die Schritte 1 und 2 wie gewohnt aus. Den Chip auszulesen lohnt sich trotzdem, auch wenn diese Firmware keine Varianten hat.',
          'Setze in Schritt 4 das Häkchen bei **Ich habe ein rohes .bin-Abbild statt eines Release-Archivs** und lade die Datei. Die App liest ihren Kopf, erkennt ein vollständiges Abbild und schlägt `0x0` vor.',
          'Bestätige, dass du trotzdem schreiben willst. Eine nackte `.bin` trägt keine Variantenkennung, also lässt sich nichts gegen deine Hardware prüfen. Hier ist das weniger schlimm als sonst, weil es bei dieser Firmware keine falsche Variante gibt.',
          'Mach in Schritt 5 zuerst die Sicherung und schreibe dann.',
        ],
      },
      {
        type: 'note',
        text: 'Die Sicherung ist hier wichtiger als irgendwo sonst auf dieser Website. Zu dieser Firmware gibt es keine Releases, auf die du ausweichen, und keine Versionsnummern, zu denen du zurückkehren könntest. Eine Kopie dessen, was vorher auf dem Radio war, ist dein einziger verlässlicher Rückweg.',
      },
      { type: 'h2', text: 'Das meiste in dieser App bleibt stumm' },
      {
        type: 'p',
        text: 'Diese Firmware sendet **keine Statuszeile**. Den Werten im Statusfeld, im Logbuch und in der Bandanzeige fehlt damit die Quelle, und nicht gemeldete Werte erscheinen als **—** statt als irreführende Null. Bedienelemente, die nicht funktionieren können, blendet die App aus, statt sie auszugrauen: Bei einem Radio, das als Berndt bestätigt ist, fehlen Speicherleiste, Theme-Editor, Kalibrierung, Sleep, Spektrum-Scanner und Suchlauf samt ihren Tastenkürzeln. Außerdem nimmt sie nur etwa **einen Befehl alle fünf Sekunden** an; die App passt ihr Tempo daran an und zeigt dir einen Countdown.',
      },
      {
        type: 'p',
        text: 'Die App übernimmt dieses Profil nie von selbst. Sie fragt einmal pro Radio und merkt sich deine Antwort für dieses Gerät. Warum sie fragt und was sie nach deinem Ja sendet, steht unter [Alternative Firmware (auf Englisch)](/guides/alternative-firmware).',
      },
      { type: 'h2', text: 'Zurück zur offiziellen Firmware' },
      {
        type: 'p',
        text: 'Nichts an dieser Firmware erschwert den Rückweg. Es ist ein gewöhnlicher ESP32-S3-Schreibvorgang in die andere Richtung.',
      },
      {
        type: 'ol',
        items: [
          '**Schreibe deine Sicherung zurück**, ein vollständiges Abbild an `0x0`, genau so, wie es ausgelesen wurde. [Firmware sichern und wiederherstellen (auf Englisch)](/guides/firmware-backup-recovery) beschreibt das.',
          '**Oder installiere ein offizielles Release von Grund auf neu**, mit dem [Installer](/firmware) oder auf einem der Wege unter [Firmware installieren](/guides/installing-firmware). Diesmal kommt es wieder auf die Variante an, lass also Schritt 2 deine Platine auslesen.',
          '**Lösche die gespeicherte Antwort der App.** **Nicht diese Firmware?** im Verbindungsmenü vergisst die Bestätigung, die du für dieses Radio gegeben hast. Beim nächsten Verbinden beginnt die Erkennung dann von vorn.',
        ],
      },
      {
        type: 'p',
        text: 'Bist du wieder bei der offiziellen Firmware, erklärt [Firmware-Versionen](/guides/firmware-versions), was dir ihre Versionsnummer tatsächlich bringt.',
      },
    ],
    faqs: [
      {
        q: 'Wo bekomme ich die ATS-Mini-Firmware von H. J. Berndt?',
        a: 'Auf der Seite des Autors, hjberndt.de, nicht auf GitHub. Es gibt zwei Downloads, einen Build mit Bluetooth LE und einen ohne, jeweils ein ZIP mit einer einzigen .bin-Datei. Die Seite ist ein Entwicklungstagebuch, kein Handbuch, und es gibt weder Versionsnummern noch Versionshinweise.',
      },
      {
        q: 'Braucht die Firmware von Berndt den OSPI- oder den QSPI-Build?',
        a: 'Weder noch. Es gibt nur eine Datei, und sie deckt beide PSRAM-Typen ab. Der Autor schreibt, dass es bewusst bei einem Build ohne Unterscheidung zwischen OSPI und QSPI bleibt. Die Frage nach der Variante, die bei der offiziellen Firmware wichtig ist, stellt sich also nicht.',
      },
      {
        q: 'Wie wird die Firmware von Berndt geflasht?',
        a: 'Als ein vollständiges Abbild an Adresse 0x0. Die einzelne .bin im ZIP enthält Bootloader, Partitionstabelle und Firmware zusammen, aufgebaut wie die zusammengeführte Datei der offiziellen Firmware; eine Variante mit drei Dateien gibt es nicht. Jedes Flash-Werkzeug für den ESP32-S3 kann sie schreiben, auch der Installer auf dieser Website über seine Option für rohe Abbilder.',
      },
      {
        q: 'Wie komme ich nach Berndts Firmware zur offiziellen zurück?',
        a: 'Schreibe die Sicherung, die du vor dem Flashen gemacht hast, an 0x0 zurück, oder installiere ein offizielles Release von Grund auf neu. Dabei brauchst du wieder den richtigen Build für deine Platine, OSPI oder QSPI. Lösche danach die gespeicherte Antwort der App mit „Nicht diese Firmware?“ im Verbindungsmenü, damit sie die Firmware beim nächsten Verbinden neu erkennt.',
      },
    ],
  },
};
