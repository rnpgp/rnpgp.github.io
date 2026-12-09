import { readFileSync } from 'node:fs';
import { convert as convertAdoc } from 'asciidoctor';
import { marked } from 'marked';
import { emitNewsml, loadMarkdownPosts, validateOutput } from 'newsmlg2';
import { parse as yamlParse } from 'yaml';

const cfg = yamlParse(readFileSync('spoke.yaml', 'utf8'));
const posts = loadMarkdownPosts({ contentDir: cfg.contentDir });

const renderedAdoc = new Map();
for (const p of posts) {
  if (p.format === 'adoc') {
    renderedAdoc.set(p, await convertAdoc(p.body, { safe: 'safe', attributes: { sectids: '' } }));
  }
}

const n = emitNewsml({
  spoke: { id: cfg.id, name: cfg.name, base: cfg.base },
  posts,
  outDir: cfg.outDir,
  renderBody: (body, post) =>
    post.format === 'adoc' ? renderedAdoc.get(post) : marked.parse(body, { async: false }),
});

const errors = validateOutput(cfg.outDir);
if (errors.length) {
  for (const e of errors) console.error(`newsml: ${e}`);
  process.exit(1);
}
console.log(`newsml: ${n} item(s) -> ${cfg.outDir}`);
