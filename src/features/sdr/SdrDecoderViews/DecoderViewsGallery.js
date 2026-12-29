'use client';

// App code (not a port).
// The UI gallery's "Decoder views" section: every view
// on the fixture outputs, for design QA and the axe / 320 px spec
// (e2e/specs/sdr/decoder-views.spec.mjs). Dev route only: reached from
// UiGallery.js through one inline ssr:false dynamic(). It wraps itself in
// SdrMessages, because the SdrDecoderViews strings ride in sdr.js.

import { useId, useMemo, useState } from 'react';
import SdrMessages from '../SdrMessages/SdrMessages';
import DecoderTable from './DecoderTable';
import ExportMenu from './ExportMenu';
import ImageView from './ImageView';
import MapView from './MapView';
import MessageList from './MessageList';
import { ENCRYPTED_ROW, TABLE_COLUMNS, imageInProgress, listRows, mapView, tableRows } from './viewFixtures';
import S from './DecoderViewsGallery.module.scss';

function Views() {
  const uid = useId();
  const [grid, setGrid] = useState(null);
  const [exported, setExported] = useState('');
  const rows = useMemo(() => [...listRows(600), ENCRYPTED_ROW], []);
  const table = useMemo(() => tableRows(12), []);
  const image = useMemo(() => imageInProgress(), []);
  const map = useMemo(() => mapView(), []);
  const id = name => `${uid}-${name}`;
  return (
    <div className={S.root} data-testid="decoder-views-gallery">
      <section className={S.block} aria-labelledby={id('list')}>
        <h3 id={id('list')} className={S.title}>Message list (600 rows, one encrypted)</h3>
        <MessageList rows={rows} dropped={0} labelledBy={id('list')} />
      </section>
      <section className={S.block} aria-labelledby={id('table')}>
        <h3 id={id('table')} className={S.title}>Table (every column kind)</h3>
        <DecoderTable columns={TABLE_COLUMNS} rows={table} labelledBy={id('table')} />
      </section>
      <section className={S.block} aria-labelledby={id('image')}>
        <h3 id={id('image')} className={S.title}>Image (120 of 256 lines)</h3>
        <ImageView image={image} onSave={() => setExported('png')} />
      </section>
      <section className={S.block} aria-labelledby={id('map')}>
        <h3 id={id('map')} className={S.title}>Map with its table twin</h3>
        <MapView map={map} receiver={grid} onSetReceiver={setGrid} labelledBy={id('map')} />
      </section>
      <section className={S.block} aria-labelledby={id('export')}>
        <h3 id={id('export')} className={S.title}>Export menu</h3>
        <div className={S.inline}>
          <ExportMenu formats={['csv', 'kml', 'gpx', 'adif', 'json']} onExport={setExported} />
          <p className={S.out} data-testid="decoder-views-exported">{exported ? `Chosen: ${exported}` : ''}</p>
        </div>
      </section>
    </div>
  );
}

export default function DecoderViewsGallery() {
  return (
    <SdrMessages>
      <Views />
    </SdrMessages>
  );
}
