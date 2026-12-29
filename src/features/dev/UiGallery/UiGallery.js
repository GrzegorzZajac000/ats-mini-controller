'use client';

import {
  Antenna, BookOpen, Download, Gauge, Heart, Inbox, NotebookPen, Radio, ScanLine, Search, Share2, Sun,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import useAppearance from '@/shell/appearance/useAppearance';
import Badge from '@/ui/Badge/Badge';
import Breadcrumb from '@/ui/Breadcrumb/Breadcrumb';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Dialog, { Drawer, Sheet } from '@/ui/Dialog/Dialog';
import Disclosure from '@/ui/Disclosure/Disclosure';
import EmptyState from '@/ui/EmptyState/EmptyState';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import Field from '@/ui/Field/Field';
import FilterChips from '@/ui/FilterChips/FilterChips';
import IconButton from '@/ui/IconButton/IconButton';
import Input from '@/ui/Input/Input';
import Kbd from '@/ui/Kbd/Kbd';
import ListRow from '@/ui/ListRow/ListRow';
import Readout, { ReadoutList } from '@/ui/Readout/Readout';
import Segmented from '@/ui/Segmented/Segmented';
import Select from '@/ui/Select/Select';
import SignalMeter from '@/ui/SignalMeter/SignalMeter';
import Skeleton from '@/ui/Skeleton/Skeleton';
import Slider from '@/ui/Slider/Slider';
import StatusChip from '@/ui/StatusChip/StatusChip';
import Stepper from '@/ui/Stepper/Stepper';
import Switch from '@/ui/Switch/Switch';
import Tabs, { TabPanel } from '@/ui/Tabs/Tabs';
import Tile from '@/ui/Tile/Tile';
import Toast from '@/ui/Toast/Toast';
import ToolCard from '@/ui/ToolCard/ToolCard';
import S from './UiGallery.module.scss';

// Every redesign primitive in every state, for design QA and as
// the target of the axe and screenshot specs (e2e/specs/a11y, visual). A 404
// in production unless NEXT_PUBLIC_UI_GALLERY=1 (the Playwright build);
// noindex. Dev tooling, so the copy is English only.

// The RTL-SDR decoder views, fixture data, in their
// own lazy chunk so no SDR code enters this page's initial load. Folded
// away in a production build (the page is a 404 there; next.config.mjs
// always defines the flag): its chunk group alone re-split the pages'
// shared chunks, +52 B gzip on /en.
const DecoderViewsGallery = process.env.NODE_ENV !== 'production' || process.env.NEXT_PUBLIC_UI_GALLERY === '1'
  ? dynamic(() => import('@/features/sdr/SdrDecoderViews/DecoderViewsGallery'), { ssr: false })
  : null;

const VARIANTS = ['primary', 'secondary', 'ghost', 'danger', 'support'];
const BANDS = ['VHF', 'MW1', '41M', '31M', '25M', '20M'];

function Section({ id, title, children }) {
  return (
    <section className={S.section} aria-labelledby={id}>
      <h2 id={id} className={S.sectionTitle}>{title}</h2>
      <div className={S.row}>{children}</div>
    </section>
  );
}

export default function UiGallery() {
  const ta = useTranslations('Appearance');
  const { preference, setPreference } = useAppearance();
  const [unit, setUnit] = useState('mhz');
  const [tab, setTab] = useState('memory');
  const [band, setBand] = useState(3);
  const [volume, setVolume] = useState(35);
  const [autoShot, setAutoShot] = useState(true);
  const [topic, setTopic] = useState('all');
  const [panel, setPanel] = useState(false);
  const [open, setOpen] = useState(null);
  const close = () => setOpen(null);

  return (
    <main id="main-content" className={S.page}>
      <header className={S.header}>
        <h1 className={S.title}>UI gallery</h1>
        <Segmented
          label={ta('label')}
          value={preference}
          onChange={setPreference}
          options={[
            { value: 'system', label: ta('system') },
            { value: 'light', label: ta('light') },
            { value: 'dark', label: ta('dark') },
          ]}
        />
      </header>

      <Section id="g-buttons" title="Button">
        {VARIANTS.map(v => <Button key={v} variant={v} icon={Radio}>{v}</Button>)}
        <Button variant="primary" size="sm">Small</Button>
        <Button variant="primary" size="lg">Large</Button>
        <Button variant="primary" disabled>Disabled</Button>
        <Button variant="primary" loading>Uploading</Button>
        <Button as="a" href="#g-buttons" variant="ghost" icon={BookOpen}>As a link</Button>
      </Section>

      <Section id="g-icon-buttons" title="IconButton">
        <IconButton icon={Sun} label="Ghost icon button" />
        <IconButton icon={Share2} label="Secondary icon button" variant="secondary" />
        <IconButton icon={NotebookPen} label="Logbook panel" pressed={panel} onClick={() => setPanel(v => !v)} />
        <IconButton icon={Download} label="Disabled icon button" disabled />
        <IconButton icon={Search} label="Small icon button" size="sm" />
      </Section>

      <Section id="g-status" title="Badge · StatusChip · Kbd">
        {['neutral', 'accent', 'support', 'danger', 'info'].map(tone => <Badge key={tone} tone={tone}>{tone}</Badge>)}
        <StatusChip state="connected">Connected · USB</StatusChip>
        <StatusChip state="connecting">Connecting…</StatusChip>
        <StatusChip state="disconnected">Not connected</StatusChip>
        <Kbd>⌘K</Kbd>
      </Section>

      <Section id="g-card" title="Card · Readout · SignalMeter">
        <Card
          title="Radio display"
          titleAs="h3"
          className={S.wide}
          actions={<Button variant="ghost" icon={NotebookPen}>Log reception</Button>}
        >
          <ReadoutList>
            <Readout label="Frequency" value="9 580.00 kHz" />
            <Readout label="RSSI" value="42 dBµV" />
            <Readout label="SNR" value="20 dB" />
            <Readout label="Battery" value="4.05 V" />
          </ReadoutList>
          <p className={S.inline}><SignalMeter level={4} /> <span>RSSI 42 dBµV</span></p>
        </Card>
      </Section>

      <Section id="g-forms" title="Field · Input · Select · Switch">
        <Field label="Frequency" hint="e.g. 9580 or 9.58 MHz" className={S.field}>
          {p => (
            <Input
              {...p}
              inputMode="decimal"
              defaultValue="9.58"
              end={(
                <Segmented
                  size="sm"
                  label="Unit"
                  value={unit}
                  onChange={setUnit}
                  options={[{ value: 'khz', label: 'kHz' }, { value: 'mhz', label: 'MHz' }]}
                />
              )}
            />
          )}
        </Field>
        <Field label="Search" labelHidden className={S.field}>{p => <Input {...p} icon={Search} placeholder="Search stations, languages…" />}</Field>
        <Field label="Callsign" error="Use letters and digits only" errorLive={false} className={S.field}>{p => <Input {...p} defaultValue="SP9 XYZ!" />}</Field>
        <Field label="Band" className={S.field}>
          {p => <Select {...p} defaultValue="31M">{BANDS.map(b => <option key={b}>{b}</option>)}</Select>}
        </Field>
        <Switch label="Auto screenshot" description="Capture after every change" checked={autoShot} onChange={setAutoShot} className={S.field} />
      </Section>

      <Section id="g-steppers" title="Stepper · Slider">
        <Stepper
          label="Band"
          value={BANDS[band]}
          previousLabel="Previous band"
          nextLabel="Next band"
          onPrevious={() => setBand(i => (i + BANDS.length - 1) % BANDS.length)}
          onNext={() => setBand(i => (i + 1) % BANDS.length)}
          className={S.stepper}
        />
        <Stepper label="Mode" value="FM" disabled onPrevious={() => {}} onNext={() => {}} className={S.stepper} />
        <Slider label="Volume" min={0} max={63} value={volume} onChange={setVolume} className={S.field} />
      </Section>

      <Section id="g-tabs" title="Tabs · FilterChips">
        <div className={S.wide}>
          <Tabs
            label="Memory and stations"
            idBase="g-side"
            value={tab}
            onChange={setTab}
            tabs={[{ value: 'memory', label: 'Memory', count: 12 }, { value: 'stations', label: 'Stations', count: 2481 }]}
          />
          <TabPanel idBase="g-side" value="memory" active={tab === 'memory'} className={S.panel}>12 memory slots</TabPanel>
          <TabPanel idBase="g-side" value="stations" active={tab === 'stations'} className={S.panel}>2 481 EiBi stations</TabPanel>
        </div>
        <FilterChips
          label="Topic"
          value={topic}
          onChange={setTopic}
          options={[{ value: 'all', label: 'All' }, { value: 'basics', label: 'Getting started' }, { value: 'dx', label: 'DX' }]}
        />
      </Section>

      <Section id="g-nav" title="Breadcrumb · ListRow · ToolCard · Tile">
        <Breadcrumb items={[{ label: 'Guides', href: '/guides' }, { label: 'Receiving RDS' }]} />
        <div className={S.list}>
          <ListRow href="/guides" icon={BookOpen} label="Guides" current />
          <ListRow icon={Gauge} label="Propagation" description="Solar flux, K-index, bands" onClick={() => {}} />
        </div>
        <ToolCard icon={ScanLine} title="Spectrum scanner" description="Sweep a band, see RSSI/SNR peaks" onClick={() => {}} className={S.card} />
        <Tile icon={Gauge} label="Propagation" />
        <Tile icon={Antenna} label="Audio" pressed />
      </Section>

      <Section id="g-feedback" title="Skeleton · EmptyState · Toast · ExternalLink">
        <div className={S.skeletons}>
          <Skeleton width="60%" />
          <Skeleton />
          <Skeleton width={120} height={32} radius="md" />
        </div>
        <EmptyState icon={Inbox} title="No receptions yet" description="Log one from the controller." action={<Button variant="primary">Open controller</Button>} />
        <div className={S.toasts}>
          <Toast tone="success" message="Logged 9 580 kHz AM to your logbook." onDismiss={() => {}} />
          <Toast tone="info" message="Copied a link to this configuration." onDismiss={() => {}} />
          <Toast tone="warning" message="Already logged this reception in the last minute." onDismiss={() => {}} />
          <Toast tone="error" message="Could not save this reception to your logbook." onDismiss={() => {}} />
        </div>
        <p className={S.sentence}>
          Get the <ExternalLink href="https://github.com/esp32-si4732/ats-mini">ATS Mini firmware</ExternalLink> from its repository.
        </p>
      </Section>

      <Section id="g-overlays" title="Dialog · Sheet · Drawer · Disclosure">
        <Button onClick={() => setOpen('dialog')}>Open dialog</Button>
        <Button onClick={() => setOpen('confirm')} variant="danger">Clear gallery…</Button>
        <Button onClick={() => setOpen('sheet')}>Open sheet</Button>
        <Button onClick={() => setOpen('drawer')}>Open drawer</Button>
        <Disclosure label="On this page · 3 sections" className={S.wide}>
          <ol className={S.toc}><li>Hardware</li><li>Firmware</li><li>Antennas</li></ol>
        </Disclosure>
      </Section>

      <section className={S.section} aria-labelledby="g-decoder-views">
        <h2 id="g-decoder-views" className={S.sectionTitle}>Decoder views (RTL-SDR)</h2>
        {DecoderViewsGallery && <DecoderViewsGallery />}
      </section>

      <Dialog
        open={open === 'dialog'}
        onClose={close}
        title="Welcome to ATS Mini Controller"
        titleIcon={Radio}
        footer={<><Button variant="ghost" onClick={close}>Don’t show again</Button><Button variant="primary" onClick={close}>Get started</Button></>}
      >
        <p>Control your ATS Mini from the browser: tune, manage memory, capture screenshots and scan bands.</p>
      </Dialog>
      <Dialog
        open={open === 'confirm'}
        onClose={close}
        role="alertdialog"
        size="sm"
        title="Clear all screenshots?"
        description="This removes 18 screenshots from this browser. It cannot be undone."
        footer={<><Button onClick={close}>Cancel</Button><Button variant="danger" onClick={close}>Clear all</Button></>}
      />
      <Sheet open={open === 'sheet'} onClose={close} title="More">
        <div className={S.tiles}>
          <Tile icon={Gauge} label="Propagation" />
          <Tile icon={Antenna} label="Audio" />
          <Tile icon={NotebookPen} label="Logbook" />
          <Tile icon={Heart} label="Sponsor" />
        </div>
      </Sheet>
      <Drawer open={open === 'drawer'} onClose={close} title="Menu">
        <ListRow href="/guides" icon={BookOpen} label="Guides" />
        <ListRow href="/resources" icon={Search} label="Resources" />
      </Drawer>
    </main>
  );
}
