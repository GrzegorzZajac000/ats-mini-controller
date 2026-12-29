/** Join class names, skipping falsy ones. */
export default function cx(...names) {
  return names.filter(Boolean).join(' ');
}
