// Renders one or more JSON-LD blocks as a single <script>. `data` may be a
// single schema.org object or an array of them (a top-level JSON array is valid
// JSON-LD). The `<` → < escape matches the inline script convention in
// app/layout.js and prevents the JSON from breaking out of the script element.
export default function JsonLd({ data }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, '\\u003c') }}
    />
  );
}
