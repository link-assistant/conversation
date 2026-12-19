# Verify a conversation fork

Run from the repository root after installing the JavaScript dependencies.
The optional example uses the [Meta-Ontology kernel release](https://github.com/link-foundation/meta-ontology/releases/tag/v0.21.0)
and [Meta-Language](https://github.com/link-foundation/meta-language). The
conversation libraries themselves require neither package.

```sh
sha=83a4dae274c517e57aa95b2ea1f87a99fdff1d79e400294fdbb5f07cb1c714a5
file=meta-ontology-kernel-0.21.0-sha256-$sha.tgz
gh release download v0.21.0 --repo link-foundation/meta-ontology --pattern "$file"
echo "$sha  $file" | sha256sum --check
npm install --prefix examples/ontology --ignore-scripts --no-save meta-language@0.46.0 "./$file"
node bin/conversation.js import opencode rust/tests/fixtures/opencode.json session.yaml
node bin/conversation.js ontology session.yaml | node examples/ontology/check.mjs
```

The example reconstructs the LiNo projection, lints it and proves six facts.
The user message at record 2 has two replies at records 4 and 5. The event at
record 3 participates in sequence order without becoming a parent.
