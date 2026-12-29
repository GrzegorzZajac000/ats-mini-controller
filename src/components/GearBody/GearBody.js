import { renderBlock, proseClassName } from '@/components/ProseBlocks/ProseBlocks';
import ProductCard from '@/components/ProductCard/ProductCard';
import S from './GearBody.module.scss';

/**
 * Renders an article body. Consecutive prose blocks are grouped into prose
 * wrappers (ProseBlocks' `.body`); product grids are emitted as siblings
 * OUTSIDE that wrapper. Keeping cards out of `.body` matters: the prose link
 * rule (`.body a`) would otherwise win on specificity and tint the green CTA
 * text the same green as its background.
 *
 * @param {object} props
 * @param {Array} props.blocks   Article blocks; standard prose types plus
 *                               { type:'products', ids:[productId,...] }.
 * @param {Array} props.products The gear item's static product list.
 * @param {Map<string, object>} props.snapshotById  productId -> KV snapshot.
 * @param {string} [props.lang]  Language of the editorial text when it differs
 *        from the page's locale (IT/DE render the English content). Only the
 *        content-derived parts carry it — a ProductCard's price and CTA come
 *        from the translations and stay in the page's locale.
 */
export default function GearBody({ blocks, products, snapshotById, lang }) {
  const nodes = [];
  let prose = [];

  const flushProse = (key) => {
    if (prose.length === 0) return;
    const run = prose;
    prose = [];
    nodes.push(
      <div className={proseClassName} key={`prose-${key}`} lang={lang}>
        {run.map(({ block, i }) => renderBlock(block, i))}
      </div>
    );
  };

  (blocks || []).forEach((block, i) => {
    if (block.type !== 'products') {
      prose.push({ block, i });
      return;
    }
    flushProse(i);
    const cards = block.ids
      .map((id) => products.find((p) => p.productId === id))
      .filter(Boolean);
    nodes.push(
      <div className={S.grid} key={`grid-${i}`}>
        {cards.map((product) => (
          <ProductCard
            key={product.productId}
            product={product}
            snapshot={snapshotById.get(product.productId) || null}
            lang={lang}
            placement="gear_page"
          />
        ))}
      </div>
    );
  });
  flushProse('end');

  return <>{nodes}</>;
}
