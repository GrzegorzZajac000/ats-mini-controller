// German text for the gear page with the most German search traffic. Every
// other gear page stays English on /de (see contentLocale.js). A translation
// replaces the fields below; `productDescriptions` replaces only the card text
// by productId (see getLocalizedGearItem in src/content/gear.js).
// `src/content/de/translations.test.js` pins these to their English originals.

export const GEAR_TRANSLATIONS = {
  'ats-mini-radio': {
    contentLocale: 'de',
    title: 'AMNVOLT ATS Mini: V3S, V4 und V4b',
    description:
      'Worin sich AMNVOLT ATS Mini V3, V3S, V4 und V4b unterscheiden, welche du kaufen solltest und worauf du für ein echtes, flashbares Gerät achten musst.',
    categoryLabel: 'Empfänger',
    productDescriptions: {
      '1005010439215966':
        'Die aktuelle ATS-Mini-Revision und die richtige Wahl beim Neukauf. Die echten Vorteile gegenüber früheren Platinen sind Gehäuse, Kopfhörerverstärker und (bei V4a/V4b) eine Audioverbindung ab Werk zum Dekodieren von CW/RTTY am Gerät, nicht Display oder Empfang, die bei allen Versionen gleich sind. Prüfe, ob das Angebot eine echte AMNVOLT-Platine liefert.',
      '1005010779433985':
        'Eine frühere Revision auf derselben SI4732/ESP32-S3-Plattform, hier voll unterstützt und günstiger. Nimm lieber eine V3S, die korrigierte Platine: Frühe einfache V3-Geräte entladen den Akku auch ausgeschaltet.',
    },
    body: [
      {
        type: 'p',
        text: 'Das ATS Mini ist eigentlich kaum ein Produkt. Es ist ein Firmware-Projekt, esp32-si4732/ats-mini auf GitHub, das zufällig in einem kleinen, ordentlich gebauten Gehäuse unter dem Namen AMNVOLT verkauft wird. Die Hardware besteht aus einem DSP-Empfänger SI4732 von Silicon Labs und einem ESP32-S3 und deckt UKW, MW, LW und Kurzwelle samt SSB ab. Dass die Firmware offen und flashbar ist, ist überhaupt erst der Grund, warum diese Website das Radio über USB oder Bluetooth steuern kann.',
      },
      { type: 'h2', text: 'Die Versionsgeschichte ohne Marketing' },
      {
        type: 'p',
        text: 'Die Reihe verläuft V1, V2, V3, V3S, dann V4 (mit den internen Platinen V4a und V4b). V1 ist eingestellt; verkauft werden heute die V4 und die ältere V3S. Jeder Schritt hat etwas Reales geändert: Die V3 brachte eine hochohmige JFET-Eingangsstufe, die V3S behob darin einen Akku-Fehler, und die V4 brachte ein stabileres Gehäuse sowie eine kleine Verdrahtungsänderung, mit der das Radio CW und RTTY selbst dekodiert. Die Unterschiede auf einen Blick stehen in der [Vergleichstabelle](/guides/ats-mini-versions-compared).',
      },
      {
        type: 'p',
        text: 'Auch was sich nicht geändert hat, ist wissenswert. Der 1,9-Zoll-Farbbildschirm ist bei jeder Revision identisch, ebenso der Grundempfang des SI4732. Die meisten Versionsnummern betreffen Kopfhörerverstärker, Gehäuse und Dekodieren, nicht das Empfangen von mehr Sendern. Wenn ein Angebot eine neuere Platine mit einem „besseren Display“ bewirbt, ist das Marketing; es ist dasselbe Panel.',
      },
      {
        type: 'note',
        text: 'Wenn du eine „V3“ kaufst, nimm gezielt eine V3S. Frühe einfache V3-Platinen hatten die JFET-Eingangsstufe an der ungeregelten Akkuleitung, sie zog also auch bei ausgeschaltetem Radio einige Milliampere. Die V3S hat sie auf die geregelte Leitung verlegt und die Entladung beendet.',
      },
      { type: 'h2', text: 'Was V4 und „V4b“ wirklich bringen' },
      {
        type: 'p',
        text: 'Die V4 ist die aktuelle Top-Revision und die vernünftige Wahl für den Neueinstieg. Ihre Vorteile gegenüber der V3S betreffen Mechanik und Ton: ein robusteres Gehäuse und den Kopfhörerverstärker. Die Platinen V4a und V4b bringen noch etwas: Der Audioausgang des SI4732 ist ab Werk mit dem ESP32 verbunden, das Radio dekodiert CW und RTTY also, ohne dass du eine Brücke löten musst. Diese Dekodierung ist eine Firmware-Funktion, die nach einem Ein-Draht-Umbau auch auf älteren Platinen läuft; die V4b erspart dir nur den Lötkolben. Am Empfang ändert nichts davon etwas.',
      },
      { type: 'products', ids: ['1005010439215966', '1005010779433985'] },
      { type: 'h2', text: 'Worauf du vor dem Kauf achten solltest' },
      { type: 'p', text: 'Ein paar Dinge zählen mehr als die Versionsangabe:' },
      {
        type: 'ul',
        items: [
          'Bei den Kunststoffgeräten ist der auf das Gehäuse gedruckte Name AMNVOLT das Echtheitsmerkmal des Herstellers. Fälscher setzen angeblich Platinen der V1-Klasse in Metallgehäuse ohne Markenaufdruck ein, also suche nicht gezielt nach einer „Metall-V4“: Die eine offizielle Metallversion kommt bewusst ohne Marke, und ein unbeschriftetes Metallgehäuse ist ein Grund zur Prüfung, kein erstrebenswertes Merkmal.',
          'Es gibt keine V5. Das Team betrachtet die V4 als fertig, und jedes Angebot für eine „V5“ solltest du als Fälschung behandeln.',
          'Du brauchst ein datenfähiges USB-C-Kabel, kein reines Ladekabel, und Firmware, die du auf 2.34 oder neuer flashen kannst.',
          'Die Antennenbuchse ist SMA female, jede aufschraubbare Antenne oder jeder Adapter braucht also ein SMA-male-Ende. Lies vor dem Kauf den [Adapter-Ratgeber](/gear/adapters).',
        ],
      },
      {
        type: 'p',
        text: 'Diese Firmware-Version ist der konkrete Grund, beim Kauf darauf zu achten. Bluetooth-Steuerung, der schnelle Direktabstimm-Befehl `F` und die USB-Fernsteuerung, auf der diese Website aufbaut, kamen alle mit Firmware 2.34, und die USB-Fernsteuerung ist standardmäßig aus, bis du sie einschaltest (Settings, USB Port, Ad hoc). Weil die Firmware offen und flashbar ist, bleibt eine ältere V3S nicht auf alten Funktionen sitzen; sie hat dieselben 2.34-Bedienelemente wie eine V4, nur ohne reine Hardware-Extras wie den Audioabgriff ab Werk. Mehr dazu unter [Firmware-Versionen](/guides/firmware-versions) und [Verbinden über USB oder Bluetooth](/guides/connecting-usb-bluetooth).',
      },
    ],
  },
};
