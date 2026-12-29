import { ArrowRight, CircuitBoard, Radio } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import Button from '@/ui/Button/Button';
import S from './ToolAside.module.scss';

const TOOLS = {
  firmware: { href: '/firmware', icon: CircuitBoard, key: 'firmware' },
  controller: { href: '/', icon: Radio, key: 'controller' },
};

/**
 * The tool a guide is about, beside it: the firmware
 * installer for the firmware guides, the controller for the rest.
 */
export default function ToolAside({ tool = 'controller' }) {
  const t = useTranslations('Content.tools');
  const { href, icon: Icon, key } = TOOLS[tool] ?? TOOLS.controller;
  return (
    <section className={S.card} aria-labelledby={`tool-${key}`}>
      <h2 id={`tool-${key}`} className={S.title}><Icon className={S.icon} aria-hidden="true" />{t(`${key}Title`)}</h2>
      <p className={S.body}>{t(`${key}Body`)}</p>
      <Button as={Link} href={href} variant="primary" icon={ArrowRight} fullWidth>{t(`${key}Cta`)}</Button>
    </section>
  );
}
