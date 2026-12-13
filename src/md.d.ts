// Bun's text import: `import text from "./x.md" with { type: "text" }` is the file's text as a
// string. Bun bundles the file with the code, so `fv skill` prints what the file holds; this
// declaration is what tsc needs to see the same import.

declare module "*.md" {
  const text: string;
  export default text;
}
