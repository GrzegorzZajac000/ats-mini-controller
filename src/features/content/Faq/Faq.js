import { ChevronDown } from 'lucide-react';
import S from './Faq.module.scss';

/**
 * Questions and answers, as
 * native <details>: the browser exposes the expanded state, keyboard and
 * find-in-page open the matching answer, and nothing needs JavaScript. The
 * first one starts open, as in the design. `renderAnswer` formats an answer
 * (inline markup in guide FAQs).
 */
export default function Faq({ items, lang, renderAnswer = a => a, openFirst = true }) {
  return (
    <div className={S.faq} lang={lang}>
      {items.map((item, i) => (
        <details key={item.id ?? item.q} className={S.item} open={openFirst && i === 0}>
          <summary className={S.question}>
            <span>{item.q}</span>
            <ChevronDown className={S.chevron} aria-hidden="true" />
          </summary>
          <div className={S.answer}>{renderAnswer(item.a, i)}</div>
        </details>
      ))}
    </div>
  );
}
