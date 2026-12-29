# Testing Pattern

Tests use Vitest with Langium's `EmptyFileSystem` and test utilities. `createBBjTestServices` from
`test/bbj-test-module.ts` is the default entry point for new tests:

```typescript
import { EmptyFileSystem } from 'langium';
import { validationHelper } from 'langium/test';
import { createBBjTestServices } from './bbj-test-module.js';

const services = createBBjTestServices(EmptyFileSystem);
const validate = validationHelper<Program>(services.BBj);
```

It is hermetic — it injects `JavaInteropTestService` (fake Java classes such as BBjAPI, HashMap
and String; see the file for the full set) and `TestableBBjLexer`, and accepts an optional
`JavadocProvider`, so tests never reach the real java-interop socket or a shared javadoc
singleton. `createBBjServices` from `../src/language/bbj-module.js` is the production entry
point — reach for it only when a test deliberately needs the real services.

Helper functions in `test/test-helper.ts`: `initializeWorkspace()`, `findFirst()`, `findByIndex()`.

Every `.bbj` file in `test/test-data/` is automatically parsed by `example-files.test.ts` and must produce zero lexer/parser errors — drop a file there to add a parsing regression test.
