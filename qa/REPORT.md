# Independent QA report - frozen PDFReader candidate

Date: 2026-12-30 (local, evening). Worker: QA (Susan), task `task_36cda3bdef83`.

> **Latest frozen release candidate (XFA support, port 4463): see
> [Final frozen XFA candidate (port 4463)](#final-frozen-xfa-candidate-port-4463)
> at the end of this report.** It is the authoritative freeze-clearance run
> (44/44 tests passed on the frozen 55-file dist) and supersedes the earlier
> base/AcroForm and boundary candidate verdicts below for this release.

## Verdict

**Automated QA passed independently on a fresh preview of the frozen dist: no
failures.** Serial full suite: **15 passed (26.9s)**. Parallel full suite:
**15 passed (11.0s)**. Test 07 repeated six times: **12 passed (25.1s)**.
Saved-value raw `/V` vs display `/AP` / reopen checks: **all passed**. Dist
contents were byte-identical before and after every run (55 files, 4,407,187
bytes total).

## Frozen dist, served URL and stale-preview note

- Frozen dist located in the workspace: `E:\AI-playground\PDFReader\dist`
  (directory/file timestamps 2026-12-30 20:39:35 local). It is the only
  `dist` directory in the workspace.
- Served URL used for this independent run: **`http://127.0.0.1:4387/`**.
  I started this preview server myself from the repository root with
  `node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4387 --strictPort`,
  ran all checks against it, then stopped it (PID 29760) and confirmed port
  4387 was closed.
- **Stale-preview note:** an older preview server was already listening on the
  default port `4173` before this task started. I did **not** reuse or trust it,
  because it may have been launched from an earlier build and a running server
  can hide a stale/dist mismatch. Instead I served the frozen `dist` directory
  directly on a fresh port `4387` and verified over HTTP that the served
  `index.html` and referenced assets had the same SHA-256 as the frozen dist
  files before running any test (`evidence/final-independent/served-hashes-before.txt`
  and `served-hashes-after.txt`). No served URL from John was received in this
  task's chat; the earlier observed `http://127.0.0.1:4173/` is noted only as
  context and was not used for this run.

## Dist asset hashes

Every file under `dist/` was hashed recursively in sorted relative-path order.
Before-hashes and after-hashes are stored separately in
`evidence/final-independent/dist-before.txt` and `dist-after.txt`; the two
manifests are identical (same 55 files, same content; both manifest files have
SHA-256 `1a6cee7e6bae1c1cdc82d9ec7e4e5b8c149a8ad5eb59348cea1627d8170cf522`;
a line-by-line comparison showed no differences).

Core build assets:

| File | Bytes | SHA-256 (before = after) |
| --- | ---: | --- |
| `dist/index.html` | 13828 | `4ad313c90d73de1e54ba4c38330e4c917d58f45511363811208ca376075fdc39` |
| `dist/assets/index-Cg9uQuRJ.js` | 972736 | `adabbb1ce06c4599d00e963aa4c9bba8c56a4be0637b5351630ece8e70bfa16b` |
| `dist/assets/index-DIqs4lKe.css` | 130160 | `5f6eeb38698e7e0a1b2264ca79978e1b379a46307a359c800950d13ab12ac6c5` |
| `dist/assets/pdf.worker.min-yatZIOMy.mjs` | 1375838 | `1baa1844c89c80a5b2797c916e75ab29254be46d8e9cb53cb6364d7aad84be36` |

All 55 dist asset files (before-hashes; recomputed after all runs and identical):

| Asset file | Bytes | SHA-256 |
| --- | ---: | --- |
| `dist/assets/Adobe-CNS1-UCS2-fO900upv.bcmap` | 41193 | `e665837f2197c6bd08cd8955ad4d6932cee2398e2e328b25b00e6bfb3bd72af9` |
| `dist/assets/Adobe-GB1-UCS2-BA083yIo.bcmap` | 33974 | `20507620260c0c935c35afc1e70e5888aa7125d5ec7ffc03cef1959feb2c1641` |
| `dist/assets/Adobe-Japan1-UCS2-BL-4M2vS.bcmap` | 40951 | `66c5d0dc4964f4093e77b194023f3a0f689324028ec8330e1e1d0570bcba7c2f` |
| `dist/assets/Adobe-Korea1-UCS2-BEQZuOdo.bcmap` | 23293 | `857b723088be97255053562bfa41bd1075a7f7910d3bab59a0645c8bbc7060ff` |
| `dist/assets/ETHK-B5-H-1MLb5v9x.bcmap` | 4426 | `d2f10fa519336bc4efcc7b6deb9604b75429946b40d82e311cb3a97a1994c89a` |
| `dist/assets/FoxitDingbats-BaQLufoW.pfb` | 29513 | `845c752392b6c914fb989c75a08b7792b88f542d2499042ef2889f8c814a16ed` |
| `dist/assets/FoxitFixed-Dyd5Nipw.pfb` | 17597 | `b6c8fe53f134b8b6d4578cd2d544df4cee9624c4efa8d51a560fb40ea296101b` |
| `dist/assets/FoxitFixedBold-D5TuYRwj.pfb` | 18055 | `f1b7159702973f54fc86254ea38bcf3712b2a736eb3a0995751e9f4bb45ad603` |
| `dist/assets/FoxitFixedBoldItalic-BqlXQ_Yv.pfb` | 19151 | `8a000945843bd31add06aee63bf9fd41b7578b4f3242a4b7cd46349ad9d24d4d` |
| `dist/assets/FoxitFixedItalic-DqjQkmbS.pfb` | 18746 | `5007faf8320fa1fcc08b8894b356ad976f60b992ba29ee5272578bbdebaf3876` |
| `dist/assets/FoxitSerif-qbgiDIe-.pfb` | 19469 | `4f57d2b9d884af8f907bf22df6019b52d86cbf6214fdbd02b1ae05472a543f35` |
| `dist/assets/FoxitSerifBold-DZZ4CclT.pfb` | 19395 | `0bdf4b04e964139818d51eda03d566ba999fc3ba2421b1c6c51f9dc969022e80` |
| `dist/assets/FoxitSerifBoldItalic-DSQtwd_X.pfb` | 20733 | `a406cac82583bf98175cb62c87ed5e95c45fbb34eece63a10b0a13e793cb2e10` |
| `dist/assets/FoxitSerifItalic-CQs5lx9Y.pfb` | 21227 | `610ae0687198045c4db5d1a6650fd5e92536631706382eb8b72e38df578d0ae9` |
| `dist/assets/FoxitSymbol-BVtbc20u.pfb` | 16729 | `47967d055530e7357088a08403115425643ec2cdfd6201ba8af0fbd7116c1539` |
| `dist/assets/GBK-EUC-H-CAORqCkf.bcmap` | 14692 | `2103fed28650ede096a2281104a1a8a4304dae0db414342c636867522307123b` |
| `dist/assets/GBK2K-H-Cv55KPk8.bcmap` | 19662 | `3d919ae72af16c5cc6846ec87a4326a9f125e493c59d3628429d35c2c95fe8c4` |
| `dist/assets/GBKp-EUC-H-CElrnV5g.bcmap` | 14686 | `d15ebd8e81fb4fe8a244f1b1e877922e03500ac69eddf5001093e502430451d2` |
| `dist/assets/GBT-EUC-H-BTsQIL1M.bcmap` | 7290 | `dc5f44e48a39f3367ae28665027d8ab1d8cedb5a9dcc5068a900acd6709f60f9` |
| `dist/assets/GBT-H-DL9h-WkS.bcmap` | 7269 | `8afda745a505763f3ff54c8126eeb48ef376ea9ed07d9f42ff9a22c5c547ec57` |
| `dist/assets/GBTpc-EUC-H-DnIh5WJ3.bcmap` | 7298 | `7b23e2f7bfdb6c918f567b7324bf858f398bd8cd5f268d74ece19a3c91bf4f32` |
| `dist/assets/HKscs-B5-H-CXbBbq6g.bcmap` | 4437 | `08599378f41d96b40537adef6e6edcc4a787bc63f5accf47c026df4905a13914` |
| `dist/assets/KSC-Johab-H-CGtV3MPT.bcmap` | 16791 | `939993d213f68db763bf156217c217ae23af082b91a0eacecf3d11eb4ff8ef8c` |
| `dist/assets/LICENSE_LIBERATION-BDAqusgQ.` | 4414 | `93fed46019c38bbe566b479d22148e2e8a1e85ada614accb0211c37b2c61c19b` |
| `dist/assets/LiberationSans-Bold-BPt4bU5Z.ttf` | 137052 | `361c61b82d575c5c35fd9157fda8b0194bcfcd0d88ea8521a4fb5dd53d33dddc` |
| `dist/assets/LiberationSans-BoldItalic-Bj53-jFw.ttf` | 135124 | `a224075ac17495ad0a3af3bc0a419ac0704a8b3fd1095456201fb9b095fc281d` |
| `dist/assets/LiberationSans-Italic-5QhGB3P9.ttf` | 162036 | `832b4406dbef23628800d3aaad21048534ac84d7e3ad955be83b8172ed8ef512` |
| `dist/assets/LiberationSans-Regular-cbskN6YR.ttf` | 139512 | `f8ace1f892b2bd9dc1792ba7f097fa7588f84fed48321480e04de5390828221f` |
| `dist/assets/UniCNS-UCS2-H-DWzv8UhH.bcmap` | 48280 | `779428116752f34e2490a1941d24e4634c71e3c22d053b811d2090ae2fb3c704` |
| `dist/assets/UniCNS-UTF16-H-Bw0JKgCq.bcmap` | 50419 | `32ff139b3c7b91d6ad25f994701f3ce7b242906022c418fd73e6493fc228bfe5` |
| `dist/assets/UniCNS-UTF32-H-IE_GrH2i.bcmap` | 52679 | `bf26eb67fe19ee5ba915799e80ca72408400aa8342fdf6a244a4f44de8f97336` |
| `dist/assets/UniCNS-UTF8-H-BbLcFh6Q.bcmap` | 53629 | `2f2a742bcd1a84a148a4a518b9eed51a8f9c6ca5ed3bc5e2e41fff97de5dc2d8` |
| `dist/assets/UniGB-UCS2-H-D7xzRvZN.bcmap` | 43366 | `9201569b402e81ad8860650bd86350c4fa28e5dd5971f05fcacaf40f51de18ed` |
| `dist/assets/UniGB-UTF16-H-DKjbEwc0.bcmap` | 44086 | `386fd39581245c034da016a92d23f3df1117d169f996100050b264fc09a84e35` |
| `dist/assets/UniGB-UTF32-H-Behfouj5.bcmap` | 45738 | `f48a145dc4e3ed1dca1dde7111716a72306a2a4191ab05c6bae3a5c3a961cd2f` |
| `dist/assets/UniGB-UTF8-H-EROft1ro.bcmap` | 46837 | `f217b439c80ee5fa1bc2cf6d1defcc319f8d84483d166a00ee199e05a68588df` |
| `dist/assets/UniJIS-UCS2-H-2DbZ0MaQ.bcmap` | 25439 | `ad2352f40870880fbf7f8ee5abadff743fbd025fbf9830b8ada472d1c5e4da0b` |
| `dist/assets/UniJIS-UTF16-H-BlDDPdCK.bcmap` | 39443 | `f6a89c5688978548c83fcee990e205bc63c74274d5c69b49032a3bd4c49a05ee` |
| `dist/assets/UniJIS-UTF32-H-BIQPWkjv.bcmap` | 40539 | `96195950ce0fe24443d8eb426fa6b88534ec421d7bef9046f0b2362809cfba73` |
| `dist/assets/UniJIS-UTF8-H-CGusholx.bcmap` | 41695 | `798fb0bf06ab0788d1f6a91c2db7de581612eef03c628f10e8f7ecd8f70ab448` |
| `dist/assets/UniJIS2004-UTF16-H-KXixH-HI.bcmap` | 39534 | `710a32d7cb43fd6bd9dbf30da5971f8c941590f74441e208d852c2be0e74cc97` |
| `dist/assets/UniJIS2004-UTF32-H-CXrD-9YE.bcmap` | 40630 | `8d2658e18741af7937d586a57c89729a6fec0d86121197c1f8518aa58b29cdfb` |
| `dist/assets/UniJIS2004-UTF8-H-BkOctZjn.bcmap` | 41779 | `691c614ce432b3e62486efb54e5c84c6da5afe9b51b21253bde4758feb484183` |
| `dist/assets/UniJISX0213-UTF32-H-BavAhZjb.bcmap` | 40517 | `692044e1fb33445668632bc9fe7386805c624864be1ddeb29d65bb0c99fc630c` |
| `dist/assets/UniJISX02132004-UTF32-H-DAH-AgUq.bcmap` | 40608 | `f80ea5a989be30ccda5a8804baef6d3b4b044d2b339bf8b31c671b2466171cf6` |
| `dist/assets/UniKS-UCS2-H-YeUc7k1L.bcmap` | 25783 | `a1081396ab4adb6f4a5b6c15f896963c244c1c9bcb65ce5616d06096a1b9811c` |
| `dist/assets/UniKS-UTF16-H-B0dvB-Td.bcmap` | 26327 | `42d35b396286499dfae1737a07adb3a64500df37b426580bfb1d3ea872938519` |
| `dist/assets/UniKS-UTF32-H-olR_LtmR.bcmap` | 26451 | `3a01ec51ed1b828101351e337ffb8250abe11880032e5210f881170fed2588de` |
| `dist/assets/UniKS-UTF8-H-CbpebD-y.bcmap` | 27790 | `3fac9c65145f72d7d42157a3b9c5ed6904632184e6a0888f2b828699afd2002f` |
| `dist/assets/cursor-editorTextHighlight-kG3uUOwL.svg` | 5402 | `c6252b0edcb68dac87557a027180fcbdbd93466841aa34792530f7cce54cec5d` |
| `dist/assets/index-Cg9uQuRJ.js` | 972736 | `adabbb1ce06c4599d00e963aa4c9bba8c56a4be0637b5351630ece8e70bfa16b` |
| `dist/assets/index-DIqs4lKe.css` | 130160 | `5f6eeb38698e7e0a1b2264ca79978e1b379a46307a359c800950d13ab12ac6c5` |
| `dist/assets/pdf-js-worker-sEwlszte.js` | 52939 | `2331d99a9f289540f585b51ff3e6c31f60f72c57d476ad618d3d08c0ab3b0a2d` |
| `dist/assets/pdf.worker.min-yatZIOMy.mjs` | 1375838 | `1baa1844c89c80a5b2797c916e75ab29254be46d8e9cb53cb6364d7aad84be36` |
| `dist/index.html` | 13828 | `4ad313c90d73de1e54ba4c38330e4c917d58f45511363811208ca376075fdc39` |

After-run recomputation: all 55 asset hashes match the before-hashes exactly
(verified with `Compare-Object` over the two manifests: no differences), and
the served preview responses still matched the frozen dist before the server
was stopped.

## Fixture hashes

Regenerated during this run with `node fixtures/generate.js` in `qa/`
(deterministic; same as README):

| Fixture | SHA-256 |
| --- | --- |
| `qa-form-fixture.pdf` | `a99c6654a9612dc400dd75814a3b32742416e51d690c2e057a099f1971ea4e14` |
| `invalid-text.pdf` | `acd2f9f75c98544111cf92d65678e004ba19554889a6c4f44d3b38fc286fb39c` |
| `scripted-calculations.pdf` | `7d1e67edde37cb09aa5913ddbc51bc44d9bd8dc8fda54128438a39d0e0c283a3` |
| `scripted-validation.pdf` | `86e0b9c6767f7c7926d98d72daa3c8e42ba243cf939cb3d46c65a073551e2240` |
| `scripted-forbidden.pdf` | `91e489a42b5ffaece91efd28ea30d8ed54bb87a0d6201b99a26f6d372fb6976a` |
| `scripted-timeout.pdf` | `d9a302ed4d7e2a22fc36543cb690f78414761ba193eeef57bb2aede5793b03e2` |
| `scripted-errors.pdf` | `8d00a1086d02d369944e2452b4fb3c50ec34262e7c4bbfda25a40823a81ca73e` |
| `expected.json` | `e9cac94e36c744496000198ada3e0babf1f5ce1d84e8f9644375a2cada8012d9` |

## Exact commands and output summaries

All test commands ran from `E:\AI-playground\PDFReader\qa` in PowerShell
against the fresh preview; full raw stdout/stderr logs are in
`qa/evidence/final-independent/`.

1. Fixture generation (also rerun by `npm test`):

   ```powershell
   node fixtures/generate.js
   ```

   Output: wrote 7 PDFs and `expected.json` with the hashes above (full log:
   `evidence/final-independent/fixtures.txt`).

2. Fresh preview server (from repository root, run in background for the
   tests, stopped afterwards):

   ```powershell
   node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4387 --strictPort
   ```

   Served `http://127.0.0.1:4387/`; served hashes recorded in
   `served-hashes-before.txt` / `served-hashes-after.txt`.

3. Full suite, **serial** (`--workers=1`; all 7 original tests in files 01-05
   plus all 8 script-suite tests in files 06-10):

   ```powershell
   $env:APP_URL='http://127.0.0.1:4387/'; npx playwright test --config tests/playwright.config.js --workers=1 --reporter=list
   ```

   Output: `Running 15 tests using 1 worker` ... `15 passed (26.9s)`;
   **0 failed, 0 skipped**. Full log: `evidence/final-independent/run-serial.txt`.

4. Full suite, **parallel** (default Playwright workers = 8, fixture
   regeneration included through `npm test`):

   ```powershell
   $env:APP_URL='http://127.0.0.1:4387/'; npm test
   ```

   Output: fixture generation lines, `Running 15 tests using 8 workers` ...
   `15 passed (11.0s)`; **0 failed, 0 skipped**. Full log:
   `evidence/final-independent/run-parallel.txt`.

5. Test 07 repeated **six times** (serial, 2 tests x 6 = 12 runs):

   ```powershell
   $env:APP_URL='http://127.0.0.1:4387/'; npx playwright test --config tests/playwright.config.js --workers=1 tests/07-scripted-validation.spec.js --repeat-each=6 --reporter=list
   ```

   Output: `Running 12 tests using 1 worker` ... `12 passed (25.1s)`;
   **0 failed, 0 skipped**. Full log:
   `evidence/final-independent/run-test07-repeat6.txt`.

6. Saved-value raw/display/reopen evidence check (independent script driving
   the same fresh preview):

   ```powershell
   $env:APP_URL='http://127.0.0.1:4387/'; node evidence/saved-value-check.mjs
   ```

   Output: `ALL SAVED-VALUE CHECKS PASSED`. Full log:
   `evidence/final-independent/saved-value-check.txt`.

7. Collection check:

   ```powershell
   npm --prefix qa run test:list
   ```

   Output: `Total: 15 tests in 10 files`. Full log:
   `evidence/final-independent/test-list.txt`.

Note: the raw logs include Node's harmless
`Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set`
message on stderr from the npm/Playwright child processes. It is not a test
failure.

## Failures

**None.**

- Serial full suite: 0 failures (15/15 passed).
- Parallel full suite: 0 failures (15/15 passed).
- Test 07 repeated 6 times: 0 failures (12/12 passed).
- Saved-value check: 0 failures (all checks passed).
- Dist hash comparison before/after all runs: 0 differences across 55 files.

One QA-script-only adjustment was made while collecting saved-value evidence:
the first draft of `evidence/saved-value-check.mjs` expected a formatted field
to reveal its raw text on focus. The frozen app keeps the formatted display
visible while editing (select-all still replaces the value correctly), so that
non-required expectation was removed; raw persistence is verified in the saved
file's `/V` entries and is shown in the table below. The Playwright `06`, `07`
tests already pass with the display-visible behavior.

## Saved value checks: raw `/V` vs display after reopen

Saved copy produced through the frozen app's Save copy flow:

- Suggested filename: `scripted-calculations-filled.pdf`
- Saved copy path: `qa/evidence/final-independent/saved-scripted-calculations.pdf`
  (29,570 bytes, SHA-256 `59d7608b9033a12bb9f238ca2e5c9891664dd388646781896895fcf182efa58d`)
- Status message after save: `Saved a copy as â€œscripted-calculations-filled.pdfâ€. Check your browserâ€™s Downloads folder.`
- Source fixture SHA-256 before = after:
  `7d1e67edde37cb09aa5913ddbc51bc44d9bd8dc8fda54128438a39d0e0c283a3`
  (source unchanged).

Inspected with pdf-lib (`/V` values and decoded `/AP` appearance streams), then
reopened in a brand-new browser context:

| Field | Raw `/V` in saved PDF | Saved `/AP` contains display | Reopened UI shows | Persisted |
| --- | --- | --- | --- | --- |
| `lineTotal` | `"37.5"` | `$37.50` | `$37.50` | yes |
| `totalFees` | `"25"` | `$25.00` | `$25.00` | yes |
| `formattedNumber` | `"1234.5"` | `$1,234.50` | `$1,234.50` | yes |
| `eventDate` | `"01/15/2027"` | `Jan 15, 2027` | `Jan 15, 2027` | yes |
| `promoCode` | `"QA-200"` | `QA-200` | `QA-200` | yes |
| `qty` | `"3"` | `3` | `3` | yes |
| `feeA` | `"20"` | `20` | `20` | yes |
| `feeB` | `"5"` | `5` | `5` | yes |

The reopened copy is still live and editable: changing `feeA` to `30` in the
fresh session recalculated `totalFees` to `$35.00`. Raw `/V` values remained
unformatted (`37.5`, `25`, `1234.5`, `01/15/2027`) while `/AP` appearances and
the reopened UI showed the formatted display values.

## Manual status (not automated, not claimed)

- **Acrobat Reader: UNAVAILABLE - NOT VERIFIED.** Acrobat Reader was not
  available in this environment and no Acrobat open/edit/save round trip was
  performed. The saved copy was verified only with pdf-lib, PDF.js and the
  app's fresh-session reopen.
- **Narrator: NOT VERIFIED.** No Windows Narrator session was run for this
  report.
- **200% browser zoom: NOT VERIFIED.** The automated zoom-in/zoom-out,
  alignment and persistence tests passed, but no manual 200% browser-zoom
  accessibility check was performed.

## Evidence files

All under `qa/evidence/final-independent/`:

- `dist-before.txt`, `dist-after.txt`, `dist-before.count.txt`, `dist-after.count.txt`
- `served-hashes-before.txt`, `served-hashes-after.txt`
- `fixtures.txt`, `fixture-hashes.txt`
- `run-serial.txt`, `run-parallel.txt`, `run-test07-repeat6.txt`, `test-list.txt`
- `saved-value-check.txt`, `saved-scripted-calculations.pdf`

Reproducible saved-value driver: `qa/evidence/saved-value-check.mjs`.
Prior frozen-candidate evidence from the earlier task remains in
`qa/evidence/frozen-candidate-run.txt`.

## Boundary-tests follow-up (docs/script-limits.md)

Added `qa/fixtures/boundary-fixtures.js` (22 generated boundary PDFs, wired
into `fixtures/generate.js` and `expected.json`) and
`qa/tests/11-boundary-limits.spec.js` (18 tests). No app code or frozen dist
files were changed. The source of truth was `docs/script-limits.md` checked
against `src/pdf-js-interpreter.js` `JS_LIMITS` at freeze.

### Boundary candidate verification

- Frozen candidate dist: `E:\AI-playground\PDFReader\dist` (unchanged; key
  hashes as above).
- Fresh preview started by QA: `http://127.0.0.1:4523/` (my own Vite preview
  process, PID 17172, stopped after the runs; port 4523 confirmed closed).
- Served manifest verification against
  `C:/Users/xbq/AppData/Local/Temp/opencode/pdfreader-frozen-SHA256SUMS.txt`:
  `entries=55 matched=55 mismatches=0` **before** and **after** the runs
  (`qa/evidence/boundary/served-manifest-before.txt` and
  `served-manifest-after.txt`). Served index/asset hashes matched the frozen
  manifest exactly; no stale preview was reused.
- Boundary fixtures generated deterministically (`qa/evidence/boundary/fixtures.txt`,
  `fixture-hashes.txt`). Examples:
  `boundary-steps-actions.pdf` `5fcd3d86101166ecb9df6c7b71a76d2f4c86f71b3eef5d2d229d7cdf510b693f`,
  `boundary-script-length.pdf` `2d464f4cedf50057cd3803fc1af4d26ab237819ceae44f4ee7a5201842fd20d6`,
  `boundary-doc-total-ok.pdf` `e268bc59c433037be0ad6f513a72d72f1f070d0281aed4556c5dd44f4a5ca730`,
  `boundary-timeout-action.pdf` `6b32c4bb8273fc6932461b821e82e68db76eaecf76b04bd5d64915561982bece`,
  `boundary-isolation.pdf` `ff10bef6ec7ee93691710ca280537187cea3405df317c84b03a479467debb3d4`.
  All 22 boundary fixture hashes are in `qa/evidence/boundary/fixture-hashes.txt`.

### Boundary commands and output

1. Boundary spec, serial:

   `powershell
   cd qa
   $env:APP_URL='http://127.0.0.1:4523/'; npx playwright test --config tests/playwright.config.js --workers=1 tests/11-boundary-limits.spec.js --reporter=list
   `

   Output: `Running 18 tests using 1 worker` ... **`18 passed (23.1s)`**,
   0 failed, 0 skipped. Full log: `qa/evidence/boundary/run-boundary-serial.txt`.

2. Full suite after boundary spec (15 existing regressions + 18 boundary tests,
   parallel default workers = 8, includes fixture regeneration):

   `powershell
   cd qa
   $env:APP_URL='http://127.0.0.1:4523/'; npm test
   `

   Output: `Running 33 tests using 8 workers` ... **`33 passed (16.6s)`**,
   0 failed, 0 skipped. Full log: `qa/evidence/boundary/run-full-suite.txt`.

### Boundary results (all 18 passed; failures: none)

| Limit / behaviour | Allowed case | Over case asserted |
| --- | --- | --- |
| Wall-clock 1000 ms per worker request | action under 1 s and fresh action after timeout succeed | action timeout terminates worker, warning `exceeded the 1000 ms wall-clock limit ...`, field stays editable; init timeout warns on first action, open still succeeds, next valid doc opens cleanly |
| `MAX_STEPS` per action / doc script | while N=11110 and for N=19998 accepted with no warning; doc script N=11110 applies | while N=11111 and for N=19999 give `Operation limit of 100000 steps exceeded`; doc script N=11111 rolled back with limit warning and its function is unavailable |
| `MAX_SCRIPT_CHARS` 65,536 | action and doc script of exactly 65,536 chars run (markers applied, no warning) | 65,537-char action skipped with warning and stays editable; 65,537-char doc script skipped with warning |
| `MAX_TOTAL_DOC_SCRIPT_CHARS` 262,144 | 4 x 65,536 doc scripts apply (`1234`) | 5th script skipped with total-size warning and its function is undefined |
| `MAX_DOC_SCRIPTS` 64 | 64 scripts run (counter = 64) | 65th skipped with script-count warning, counter stays 64 |
| `MAX_CALL_DEPTH` 64 | `rec(63)` returns 63 | `rec(64)` gives `Call depth limit of 64 exceeded` |
| `MAX_STRING_LENGTH` 100,000 | 100,000-char repeat succeeds (`100000`) | 100,001-char result gives `String length limit of 100000 characters exceeded` |
| `MAX_ARRAY_LENGTH` 1,000 | literal, `new Array`, `push`, `concat`, `split`, index 999 all yield 1000 | 1001 cases give exact array literal/length/index limit warnings |
| `MAX_ALERTS_PER_ACTION` 20 | 20 field alerts succeed and are shown; 20 doc alerts shown at open | 21 field alerts warn and discard pending FIELD_OVER alerts/result; 21 doc alerts roll back doc function while DOC_OVER_01..20 remain reported at open (21st absent) |
| `MAX_AST_NODES` 20,000 | 20,000-node script accepted | 20,001-node script gives `Script syntax tree exceeds the 20000-node limit` |
| `MAX_PARSE_DEPTH` 100 | 100 parentheses and 100 nested arrays succeed (value 1) | 101 gives `Script nesting exceeds the 100-level limit`; 15,000 nested blocks hit converted RangeError limit `Script nesting is too deep` |
| Isolation | Worker is `type: "module"` at `pdf-js-worker-*.js`; all 15 ambient globals are own, undefined, non-writable, non-configurable in `worker.evaluate` | `eval`, `Function`, `new RegExp(...)` rejected with unsupported warnings; warnings do not block save (download succeeds and saved copy keeps editable values) |
| Stale replies | Later fresh edit wins | 5 ms poll captured no `STALE_RESULT`/`STALE_ALERT` during/after rapid edit; final value `FRESH:fresh` |
| Rejected values | Corrected values save successfully | Invalid age+email stay visible/editable with `aria-invalid=true` and `pdf-field-invalid`; save produces zero downloads and error-message lists both issues |

Observed detail (not a failure): document-init wall-clock timeout warning is
emitted to `onChange`/UI on the first field action after open rather than
immediately at open; the warning text (global + field unverified notice) is
clear and non-blocking. Document-script alert messages are shown at open and
cleared by the next edit, as documented.

Failures during development (fixed in QA tests only, no app changes): first
boundary run had 3 QA expectation mistakes â€” checking document alert messages
after an edit cleared them, expecting the init-timeout warning before any
action, and matching the PDF.js rendering worker instead of
`pdf-js-worker-*.js`. After correcting those assertions the boundary spec
passed 18/18 and the full suite passed 33/33.

## Final frozen XFA candidate (port 4463)

Authoritative freeze-clearance run. QA worker task `task_d4f820e46f01`,
worker dispatch `ctx_4c31bf9eb0a2`; frozen assets supplied by coordinator/John
worker (John-dev worker dispatch `ctx_5a4c128fa5a9`). Only files under `qa/`
were written; the frozen `dist/` was read/served, never rebuilt or modified,
and `src/` was only hashed/read.

### Candidate and hash verification

- Frozen candidate URL: **`http://127.0.0.1:4463/`** (frozen workspace dist
  `E:\AI-playground\PDFReader\dist`, 55 files, 4,437,515 bytes).
- Manifest: `C:/Users/xbq/AppData/Local/Temp/opencode/pdfreader-final-xfa-SHA256SUMS.txt`
  (55 entries). Served-versus-manifest check: **55/55 OK before and after**
  all runs (`evidence/xfa-frozen-4463/served-manifest-before.txt`,
  `served-manifest-before-restart.txt`, `served-manifest-after.txt`).
  Local frozen dist files versus manifest: **55/55 OK, 0 mismatches**.
- Frozen dist hashes before/after all runs are identical
  (`frozen-dist-hashes-before.txt` / `frozen-dist-hashes-after.txt`, 55 files,
  4,437,515 bytes total). Source snapshot hashes before/after are identical
  (`source-snapshot-hashes.txt` / `source-snapshot-hashes-after.txt`).

| Build/source file | SHA-256 |
| --- | --- |
| `dist/index.html` | `7ced50f0a36d71ce317c25c2a878ead9514d83fe1f12cd1ae09dab6ce6e6bca2` |
| `dist/assets/index-CjBRh0ER.js` | `7da77324204635051849cd562ddb5eee25a49bbf221d1a0aa8ccb1779472198d` |
| `dist/assets/index-3wqlxYh_.css` | `b17cd87791bc4e4e286aa0532d83d5728436830391ab022c69faa9d0b936dfca` |
| `src/pdf.js` (21:39:03) | `7153dbaa6deab1eb13814a2c2475930bf716411fcdf56da5331ed6694d494a7f` |
| `src/pdf-actions.js` (21:33:59) | `2aa66564abddf68cb4cb90d64845ff7588264fa570791a68cf8fbad5b9a430a2` |
| `src/main.js` (21:40:49) | `2775dccb3ea18e183a6d06cca2380f69a3a018d67bb59eae4d7c41a91c0744de` |
| `src/pdf-js-interpreter.js` | `b65a67b3272f72d87956c672672062454761f65fbb570f5510d4a006c4e315a1` |
| `src/pdf-js-worker.js` | `c7cec28a1a0c4ccf86821fa179cd5d8c50f02b7df569c7c78ce8ce00e108da76` |
| `src/styles.css` | `54ede77636d35497a169f31b7461d9abfc9a1012500e26e8ed0cf672daef98be` |

Server note: the original John preview process on 4463 disappeared during the
session; QA restarted Vite preview read-only from the frozen workspace `dist`
on the same loopback port 4463 (recorded PID 36820), re-verified 55/55 served
hashes against the manifest, then ran all authoritative checks and stopped the
preview afterwards. The superseded 4399 baseline (known disable-after-click
gap) and the 4413 build #2 preview (same source snapshot as frozen 4463;
server stopped before its run completed) are parked in
`evidence/xfa-prefreeze-4399/` and `evidence/xfa-prefreeze-4413/`; neither was
used for the final verdict.

### Commands and results on frozen 4463

All commands run from `E:\AI-playground\PDFReader\qa` in PowerShell with
`APP_URL=http://127.0.0.1:4463/`; full logs are in
`qa/evidence/xfa-frozen-4463/`.

1. Full XFA spec (11 tests), serial:

   ```powershell
   $env:APP_URL='http://127.0.0.1:4463/'; npx playwright test --config tests/playwright.config.js --workers=1 tests/12-xfa.spec.js --reporter=list
   ```

   Output: `Running 11 tests using 1 worker` ... **`11 passed (27.2s)`**;
   0 failed, 0 skipped. Log: `xfa-suite-4463.txt`.

2. Original 15 regressions (specs 01-10), serial:

   ```powershell
   $env:APP_URL='http://127.0.0.1:4463/'; npx playwright test --config tests/playwright.config.js --workers=1 tests/01-multipage-render.spec.js tests/02-zoom.spec.js tests/03-fill-all-fields.spec.js tests/04-save-reopen-roundtrip.spec.js tests/05-invalid-file.spec.js tests/06-scripted-calculations.spec.js tests/07-scripted-validation.spec.js tests/08-scripted-forbidden.spec.js tests/09-scripted-timeout.spec.js tests/10-scripted-error-recovery.spec.js --reporter=list
   ```

   Output: **`15 passed (20.3s)`**; 0 failed, 0 skipped. Log:
   `regressions-15-4463.txt`.

3. Boundary 18 tests, serial:

   ```powershell
   $env:APP_URL='http://127.0.0.1:4463/'; npx playwright test --config tests/playwright.config.js --workers=1 tests/11-boundary-limits.spec.js --reporter=list
   ```

   Output: **`18 passed (22.1s)`**; 0 failed, 0 skipped. Log:
   `boundary-18-4463.txt`.

4. Complete suite in one serial run (15 + 18 + 11 = 44 tests):

   ```powershell
   $env:APP_URL='http://127.0.0.1:4463/'; npx playwright test --config tests/playwright.config.js --workers=1 --reporter=list
   ```

   Output: `Running 44 tests using 1 worker` ... **`44 passed (1.1m)`**;
   0 failed, 0 skipped. Log: `complete-suite-44-4463.txt`.
   Collection: 44 tests in 12 files.

**Failures on frozen 4463: none.** The raw logs include only Node's harmless
`NO_COLOR`/`FORCE_COLOR` warning on stderr.

### Four-edit reconciliation and corruption check (real unsigned sample)

Edit all four together before one save on `samples/xfa_filled_unsigned.pdf`:
PAFamilyName `TESTFAMILY`, UCI `987654321`, LangPref `02`, sponsor DOBYear
`1789`. Saved copy: `evidence/xfa-frozen-4463/saved-copies/xfa_filled_unsigned-filled.pdf`
(2,524,882 bytes, SHA-256
`5b86fb4393837958a906924bb31d81ba4040f390956c6a97a1311807b9220962`);
source sample unchanged (`69cc598eee241cc27527be01801828960ec34d10bd20a8b6e5ce9136e8fe2677`).
Active datasets resolution by catalog/xref (`Trailer /Root -> AcroForm /XFA`):
stream offset 1,954,057, raw (uncompressed) length 481,462; catalog-resolved
length 481,462; **catalog matches highest-offset packet, no error**. Template
packet byte-identical before/after. Datasets prefix before `<xfa:data>`
(474,735 bytes, including `LOVFile`) and suffix after `</xfa:data>` are
byte-identical; `LOVFile` is byte-equal and deep-equal, `Other lic="04"` is
present with its 3 children; no replacement corruption. Decoded XML diff:
exactly **four** leaf changes, 9,719 of 9,733 elements unchanged (the other
changed entries are the ancestor elements of the four edited leaves):

| Field / control | Active XML path (under `/xfa:datasets[0]/xfa:data[1]/form1[0]/Part1[0]`) | Original | Saved | Reopened browser | Reopened Node enableXfa |
| --- | --- | --- | --- | --- | --- |
| `PAFamilyName` (Family Name) | `SponsorDetails[1]/genDetails[1]/q4[3]/PAFamilyName[0]` | `Euler` | `TESTFAMILY` | `TESTFAMILY` | `TESTFAMILY` |
| `UCI` (UCI/Client Id) | `SponsorDetails[1]/q7New[7]/UCI[0]` | `123456789` | `987654321` | `987654321` | `987654321` |
| `LangPref` (Language Preference) | `SponsorDetails[1]/genDetails[1]/q2[1]/LangPref[0]` | `01` | `02` | `02` | `02` |
| `DOBYear` (sponsor, Person you are sponsoring) | `SponsorDetails[1]/genDetails[1]/PADOB[4]/DOBYear[2]` | `1707` | `1789` | `1789` | `1789` |
| `DOBYear` (applicant, must remain unchanged) | `SponsorDetails[1]/q3-4-5[5]/dob[1]/DOBYear[2]` | `1777` | `1777` | `1777` | `1777` |

All four edits persisted and reopened; the final build's XML diff has **four**
leaf changes (the sponsor DOBYear leaf is present as `1707 -> 1789` and the
applicant DOBYear remains `1777`), so there is no missing fifth/unexplained
edit to escalate. `GivenName` whitespace is preserved **exactly** on this
build (`"Johanna Elisabeth Rosina "` with trailing space before and after;
`whitespaceExactPreserved=true`); the coordinator-approved benign GivenName
normalization fallback was not needed/observed. Full machine-readable
reconciliation: `evidence/xfa-frozen-4463/four-edit-reconciliation.json` and
`saved-copies-evidence-4463.txt`.

Node `enableXfa` reload of the saved bytes: 7 pages, 269 controls, all values
above rendered; **0 errors, 0 non-font warnings**. PDF.js emitted 5 benign font
fallback diagnostics in the Node legacy build (`XFA - Cannot find the font:
Courier New` and `PdfJS-Fallback-Regular/Bold/Italic/BoldItalic` fallback
warnings); these do not affect values, reopen or save verification.

### Synthetic dynamic / external-refs upfront disabled checks

On frozen 4463 both `generated/xfa-dynamic.pdf` and
`generated/xfa-external-refs.pdf` open as 2-page XFA with 8 distinct labeled
controls (`Full name`, `Quantity`, `Start date`, `Subscribe to updates`,
`Email`, `Phone`, `Post`, `Country`), single-page surface, readable text, and
**Save disabled upfront** with the exact reason:
`Saving is disabled because edits to this XFA form cannot be saved reliably (this form's XFA data bindings are not supported for safe saving). Open the form in Adobe Acrobat Reader, or ask the sender for a saved copy in AcroForm format.`
For both fixtures QA verified: reason appears exactly once in the live
`status`/`aria-live=polite` region and exactly once in `#saveDisabledReason`;
`save-pdf` has `aria-describedby="saveDisabledReason"`, `title` equal to the
reason, and `aria-label` `Save copy (disabled: <reason>)`; no `Saving is
disabled: Saving is disabled` duplication; editing keeps dirty state and the
value; dismissing the notice then pressing Ctrl+S downloads nothing, keeps the
unsaved-edits status and value/dirty state, and re-shows the reason once;
no retry advice and no Retry button for this permanent limitation. Offline
isolation also asserts zero external/non-GET requests for the external-refs
fixture. Log: `xfa-suite-4463.txt` test 9 (passed).

### Other XFA acceptance evidence (frozen 4463)

- Signed `samples/xfa_filled_imm1344e.pdf`: 7 pages; 64 page-1 controls in the
  XFA layer (47 visible, remaining conditionally hidden); Save disabled;
  exact signature reason visible in the live region, `#saveDisabledReason`,
  title and aria-label; Ctrl+S produces zero downloads; source unchanged.
- Hybrid `samples/hybrid-test.pdf` and `generated/xfa-hybrid.pdf`: AcroForm
  view (canvas + annotation layer, no `.xfaLayer`), divergence warning,
  saving syncs both AcroForm raw `/V` and active appended `xfa:datasets`
  (`HYBRID EDIT` / `Hybrid Kit Edit`), catalog/xref match highest-offset
  packet, template unchanged, datasets diff only `fullName`, reopen shows the
  edited value and still warns divergence. Saved copies:
  `saved-copies/hybrid-test-filled.pdf` (`e3c9c450aa996e2ee00f4a37a05dd5502a23f47531310fdc26b08bf411e7ed79`)
  and `saved-copies/xfa-hybrid-filled.pdf`
  (`f38ba1396bef791447d9b36e4e9dd1d1a6ab64c6c0a051ac481a93c74d770b8a`).
- `xfa_issue14315.pdf` renders content with non-saveable reason and zero
  downloads; `xfa_issue22023.pdf` and `xfa_without_dr_fonts.pdf` show the
  exact generic `XFA_UNSUPPORTED_MESSAGE`, disabled Save, no stale content and
  recover on a valid document; `xfa-placeholder-only.pdf` and
  `xfa-missing-template.pdf` reject cleanly with the same exact message.
- DOBYear ground truth from raw bytes in both real samples: sponsor path
  `SponsorDetails/genDetails/PADOB/DOBYear` = `1707` (label "Question 5 Person
  you are sponsoring Date of Birth Year"), applicant path
  `SponsorDetails/q3-4-5/dob/DOBYear` = `1777`; 7 pages; browser renders the
  sponsor control as `1707` and it is editable.
- XFA fixture/sample hashes used (unchanged): `xfa-dynamic.pdf`
  `8ee69f7954ce545405d9a06cbe059c0e40cc5c4d21bfb112b2f3f524c8a22778`,
  `xfa-external-refs.pdf`
  `17f3fc020f817550ab9b98e416a902f46ea3552d4fa9f8287d400ded9ec6325d`,
  `xfa-hybrid.pdf`
  `148b8f944ac158d99538fac979e949f92402874e0270cdd3882ce2a460b23ec6`,
  `xfa-placeholder-only.pdf`
  `afb3e20a51eaf35becc7245b27b8d178a41f19ccbac9f722e9bf05f2ddcce967`,
  `xfa-missing-template.pdf`
  `e3716f72c9babf35872357a1c220a394a7c0adde36c92550a04c90aab3e6f733`;
  `xfa_filled_unsigned.pdf`
  `69cc598eee241cc27527be01801828960ec34d10bd20a8b6e5ce9136e8fe2677`,
  `xfa_filled_imm1344e.pdf`
  `8313c52ea97b49908137fd744e85fc37584b502210fcc0a73d6c272cca9d7889`,
  `hybrid-test.pdf`
  `e9f3d716ee0b2713f3ae62f04e8d04d968c4d964eb3011bc58319961631979d2`,
  `xfa_issue14315.pdf`
  `d039a40ea28384bae8d1a24929a4288aae1aeb433c441fd39c04fad618fa6f19`,
  `xfa_issue22023.pdf`
  `d05c01e28f093cf0c1aa9bde79474709ae9339ff4b8c7760ec5fc19ce52bf3ba`,
  `xfa_without_dr_fonts.pdf`
  `bf4675f9b579e5b4b1c70d56c3083c2b467e01a947d7a872d3eb4ee3624160ca`.

### Findings / triage summary

- **QA helper fixes (not engine defects):** newest datasets packet selection
  was fixed; raw catalog/xref resolution now cross-checks and throws on any
  catalog-versus-highest-offset mismatch; `datasetsTextAt` uses absolute child
  indices matching diff paths; the reason assertion now compares
  `#saveDisabledReason`/live-region item text and tolerates the UI prefix
  logic without comparing whole region headings.
- **Old 4399 known gap (parked, superseded):** Save was enabled before click
  and only disabled after a failed save for both synthetic dynamic fixtures
  (zero downloads, error "saved XFA data could not be verified (the datasets
  structure changed)", no retry button, dirty state retained). On frozen 4463
  the upfront `canSave:false` preflight fixes this: Save is disabled before
  interaction with the exact reason.
- **Old transient corruption finding (resolved on final serializer):** an
  earlier saved unsigned copy trimmed the unrelated `GivenName` trailing
  space and re-serialized XML entities in the LOVFile prefix. On frozen 4463
  the `GivenName` trailing space is preserved exactly, the datasets prefix
  before `<xfa:data>` and suffix after `</xfa:data>` are byte-identical,
  `LOVFile` including `Other lic="04"` is byte/deep-equal, and the leaf diff
  contains only the four intended edits. Severity of the earlier whitespace
  normalization (if ever seen on a future build): benign, non-blocking.
- **Performance note (informational, not a failure):** Chrome open time over
  3 runs rose from 597/413/397 ms to 1416/1187/1311 ms on the real sample and
  from about 95 ms to about 200 ms on the synthetic dynamic fixture after the
  XFA preflight/render changes.

### Manual status (NOT VERIFIED on frozen 4463)

- **Acrobat Reader: NOT VERIFIED.** Not performed in this environment.
- **Narrator: NOT VERIFIED.** No Windows Narrator session was run.
- **200% browser zoom: NOT VERIFIED.** Automated zoom tests passed, but no
  manual 200% browser-zoom check was performed.

### Evidence files (frozen 4463)

All under `qa/evidence/xfa-frozen-4463/`: `served-manifest-before.txt`,
`served-manifest-before-restart.txt`, `served-manifest-after.txt`,
`frozen-dist-hashes-before.txt`, `frozen-dist-hashes-after.txt`,
`source-snapshot-hashes.txt`, `source-snapshot-hashes-after.txt`,
`xfa-suite-4463.txt`, `regressions-15-4463.txt`, `boundary-18-4463.txt`,
`complete-suite-44-4463.txt`, `four-edit-reconciliation.json`,
`saved-copies-evidence-4463.txt`, and `saved-copies/`. QA driver scripts:
`qa/tests/xfa-raw.js`, `qa/scripts/verify-served-manifest.mjs`,
`qa/scripts/hash-dir.mjs`, `qa/scripts/summarize-xfa-saved.mjs`.

## Follow-up fix: encrypted XFA forms with an empty user password

**Reported issue:** `pdf-files/imm0008e.pdf` and `pdf-files/cit0002e.pdf` could
not be opened. Both are official pure-XFA forms encrypted with the Standard
security handler using an **empty user password** (permission-protected, no
open password). The previous engine rejected any document whose metadata
contained `EncryptFilterName`, even though PDF.js had already decrypted it
successfully. Files that actually require an open password still fail with
`PasswordException` and remain unsupported.

**Fix (follow-up to the frozen 4463 candidate):**

- `src/pdf.js` now allows encrypted documents that PDF.js decrypts
  transparently to open, render, navigate and accept edits.
- Encrypted pure-XFA forms run an **encrypted persistence preflight** in
  private probe documents: sentinel edits are applied to up to six text
  controls, the probe is saved with PDF.js `saveDocument()`, reloaded with
  `enableXfa: true`, and the preflight succeeds only when at least one sentinel
  survives in the reopened XFA layout. Unproven forms get `canSave=false` with
  `ENCRYPTED_XFA_UNPERSISTABLE_REASON`; `Save copy` and `Ctrl+S` produce zero
  downloads.
- When the preflight passes, saving uses PDF.js's native XFA serializer, which
  writes the XFA datasets as an incremental update while **keeping the
  original Standard encryption**. Edited text/textarea/select values are
  mirrored into `annotationStorage`, and the saved bytes are reopened with
  PDF.js and checked for the edited values before the download is produced.
- Certification signatures with DocMDP P=2/3 (permitted form filling) allow
  this encrypted pure-XFA save path with a visible notice that signature
  validity is not assessed; ordinary signed PDFs remain save-blocked.
- The pdf-lib extraction warning is suppressed for encrypted files, and the
  password-required error message now distinguishes open-password files from
  permission-encrypted files.
- `README.md` and `docs/spec.md` updated accordingly.

**Verification on the rebuilt workspace dist (55 files, 4,441,866 bytes):**

- `pdf-files/imm0008e.pdf`: opens `ready`, 6 pages, 51 visible controls on
  page 1, Save enabled after the encrypted preflight. Edited Family name
  `POCFAMILY`, Given name `POCGIVEN` and Program `Family`; navigation preserved
  values; saved copy `imm0008e-filled.pdf` (1,032,987 bytes) still contains
  `/Encrypt` and no plaintext edit values; reopening the copy in a fresh
  browser context loads 6 pages and shows all three edited values; the reopened
  copy remains editable; certification notice is shown. Source hash unchanged.
- `pdf-files/cit0002e.pdf`: opens `ready`, 8 pages, 18 visible controls on
  page 1, Save enabled. Edited Family name `ENCRYPTED SAVE TEST` and language
  selection; saved copy `cit0002e-filled.pdf` (2,184,649 bytes) still contains
  `/Encrypt` and no plaintext edit values; fresh reopen shows the edited values
  and Save remains enabled. Source hash unchanged.
- Existing automated suite: **44/44 passed** (1.1m, serial, against
  `http://127.0.0.1:4173/`).
- New regression spec `qa/tests/13-encrypted-xfa.spec.js`: **2/2 passed**
  (full suite including it: **46/46 passed**).
- Current build assets: `dist/index.html` sha256
  `6d4e0d1d170a2f1af3dac1a7a25608f5b09e28f7448f76b3b44e2aa2c288d1f3`,
  `dist/assets/index-CLD7SqVN.js` sha256 `c6443e4778e930ec08792061eea5a6f5800a10b464564b5d1d0167a9280a4906`,
  `dist/assets/index-3wqlxYh_.css` sha256
  `b17cd87791bc4e4e286aa0532d83d5728436830391ab022c69faa9d0b936dfca`.

Manual Acrobat Reader interoperability, Narrator and 200% browser-zoom checks
remain **NOT VERIFIED** as above. Signature validity of saved certified copies
is not assessed by this app.

## Follow-up feature: choose saved filename and location

**Requested behaviour:** clicking **Save copy** (or `Ctrl+S`) must let the user
name the saved PDF and choose where it is saved before anything is written.

**Implementation:**

- `src/main.js` now opens the native **Save As** picker
  (`window.showSaveFilePicker`) directly from the user's click/keypress, with
  the suggested copy name (e.g. `report-filled.pdf`) and a PDF file-type
  filter. The user chooses folder and filename; after validation and PDF
  serialization, bytes are written through the chosen `FileSystemFileHandle`
  (`createWritable()/write()/close()`). The dirty badge only clears after the
  write succeeds. Cancelling the picker (`AbortError`) keeps edits and dirty
  state and writes nothing.
- If the picker is unavailable or blocked, an accessible in-app **Name your
  PDF copy** dialog (`#saveNameDialog`, `data-testid="save-name-input"`) asks
  for the filename and then uses the previous `<a download>` flow. It validates
  empty names, Windows-forbidden characters `\ / : * ? " < > |`, trailing
  dots/spaces, reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1-9`,
  `LPT1-9`), appends `.pdf` when omitted, rejects the source filename, supports
  Enter to confirm and Escape/Cancel to abort, and remembers the chosen name
  for the next save of the same document.
- Outputs: `index.html` (dialog), `src/styles.css` (dialog/input/error styles),
  `src/main.js` (picker/dialog/save-core refactor), `README.md` and
  `docs/spec.md` updated.
- QA support: `qa/tests/app-fixtures.js` installs a deterministic File System
  Access stub for Playwright (the native Windows picker cannot be automated):
  its handle triggers a browser download with the suggested name so all
  existing download-based tests keep working. Tests can override the handler
  or delete `window.showSaveFilePicker` to exercise cancellation, custom
  names/locations, or the in-app dialog fallback.

**Verification (rebuilt workspace dist, 55 files, 4,447,399 bytes):**

- New spec `qa/tests/14-save-filename.spec.js`: **3/3 passed**:
  1. Native picker receives suggestedName `qa-form-fixture-filled.pdf` and PDF
     type; bytes are written via the chosen handle (`%PDF-` header, >15 KB),
     no browser download occurs, status reports the custom chosen name, dirty
     badge clears, and a subsequent `Ctrl+S` pre-fills the remembered name.
  2. Cancelling the native picker keeps the edited value and dirty badge, shows
     no error, opens no fallback dialog and produces zero downloads.
  3. Fallback dialog: prefill, Cancel, empty/invalid/reserved/source-name
     errors, `.pdf` auto-append (`My Annual Report` → `My Annual Report.pdf`),
     custom download filename, status/dirty update, remembered filename on
     next save, and Escape cancel.
- Full suite: **49/49 passed** serial (1.3m), zero failures/skips.
- Current build assets: `dist/index.html` sha256
  `a31839f609c45f7362d877b1f007f6d10437d304730e26039b4457754e83d278`,
  `dist/assets/index-BUELZ3xs.js` sha256
  `d3fd2cbf1929bf7bb0b0b0809914b5831c36e48d127526e764ad26e379f2ce7d`,
  `dist/assets/index-DL7waa16.css` sha256
  `fba2e03f2c144e51dbf011acd38dc33fa74a759282491be03a8247f75fe0cd32`.

Manual testing of the real Windows Save As dialog and Acrobat Reader, Narrator
and 200% zoom remain **NOT VERIFIED** as above.

## Follow-up feature: Print to a read-only static PDF

**Requested behaviour:** a **Print** button (modelled on Acrobat Reader's print
to PDF) that turns the whole current editable document — all pages, including
AcroForm, hybrid and pure/encrypted XFA forms, with current filled values —
into a read-only static PDF file, using the filename/location save dialog.

**Implementation:**

- `index.html`: new toolbar **Print** button (`#printBtn`,
  `data-testid="print-pdf"`, title "Save a static PDF of all filled pages
  (Ctrl+P)"); `src/styles.css`: readable XFA textarea line-height/padding
  normalization for screen and print capture.
- `src/pdf.js`: new session method `buildStaticPrintPdf()`:
  - captures the focused pending edit and waits for pending field commits;
  - for AcroForm/hybrid pages, renders every page with PDF.js
    `page.render({ annotationMode: ENABLE_STORAGE, annotationStorage,
    intent: 'print', background: '#ffffff' })` at 144 DPI (scale 2), which
    draws the filled fields/checkboxes/radios/dropdowns/list selections into
    the page canvas;
  - for pure dynamic XFA pages (including encrypted real forms), renders the
    XFA page offscreen with `XfaLayer` + current `annotationStorage` values,
    overlays static text for textareas/selects (native html2canvas textarea
    captions clip or render too small), rasterises at 2× with `html2canvas`
    and waits for fonts;
  - embeds each page image into a fresh `pdf-lib` document at the original
    page size (`612×792` for the fixtures), producing a flattened PDF with
    **no form fields**, then returns the new bytes. Source bytes, dirty state
    and editable fields are untouched.
- `src/main.js`: `requestPrintStaticPdf()` / `printStaticPdfCore()` use the
  same native `showSaveFilePicker` or in-app filename dialog fallback as Save
  copy, with suggested name `<stem>-printed.pdf` (`-printed-copy.pdf` if it
  already ends `-printed`); the dialog title/description/confirm label switch
  to "Name your static PDF" / "Save static PDF". `Ctrl+P` is handled by the
  app (preventDefault) and opens the same static-PDF flow. Printing is allowed
  even when editable Save is disabled (signed/encrypted-preflight-failed/XFA
  non-persistable forms); cancelling writes nothing; preparing show progress;
  failures show "Couldn’t create the static PDF" with Retry print; successful
  static print leaves the **Unsaved edits** badge intact because the editable
  document has not been saved.
- `package.json` / `package-lock.json`: added `html2canvas@1.4.1` (bundled
  locally, no network at runtime). `README.md` and `docs/spec.md` updated.

**Verification (rebuilt workspace dist, 55 files, 4,658,989 bytes):**

- New spec `qa/tests/15-print-static.spec.js`: **3/3 passed**:
  1. AcroForm fixture: edited all field types → Print → download suggested
     `qa-form-fixture-printed.pdf`; `pdf-lib` inspection: **3 pages, 0 form
     fields, 612×792 each**, bytes > 20 KB; dirty badge still visible; Save
     copy still enabled; Ctrl+P invokes the picker again with the remembered
     printed name.
  2. Fallback dialog: title "Name your static PDF", prefill
     `qa-form-fixture-printed.pdf`, confirm label "Save static PDF", Cancel
     saves nothing and keeps dirty state, source-name rejection, custom name
     `My Static Print` → `My Static Print.pdf`, static 3-page/0-field PDF.
  3. Encrypted XFA `imm0008e.pdf`: edited Family/Given/Program → Print →
     `imm0008e-printed.pdf`; **6 pages, 0 form fields, 612×792**, no
     `/Encrypt` in the static image PDF, source SHA-256 unchanged, dirty state
     and editable XFA values preserved, Save copy still enabled.
- Manual visual inspection of generated static PDFs (rendered back with
  PDF.js + canvas): AcroForm page 1 shows the edited full name, checked
  checkbox, selected radio, Canada dropdown and selected list options with no
  widgets; `cit0002e-printed.pdf` is **8 pages / 0 fields** with readable
  "CIT PRINT NAME" and "English"; `imm0008e-printed.pdf` is **6 pages / 0
  fields** with readable "PRINT FAMILY", "PRINT GIVEN" and Program "Family".
- Full suite: **52/52 passed** serial (1.5m), zero failures/skips.
- Current build assets: `dist/index.html` sha256
  `5ab5dfcbbc3a9e83…`, `dist/assets/index-D5brZWF9.js` sha256 `811cac3f1e0d3d50…`,
  `dist/assets/index-CNUEhnLI.css` sha256
  `f97ec4dd4e6d6652bf2defb8e8fbd295b7fcc47731f3bd7cacbd38ed58c968b7`,
  `dist/assets/pdf.worker.min-DgMNm5LK.js` sha256 `462cb655bc7457a7…` (55 files,
  4,600,767 bytes).
- Deployment fix (GoDaddy / hosts without `.mjs` MIME): the PDF.js worker is now
  imported with Vite `?worker&url`, emitting `assets/pdf.worker.min-DgMNm5LK.js`
  instead of `.mjs`; no `.mjs` file remains in `dist/`. Verified by serving
  `dist/` from a strict static test server under `/pdfreader/` that returns 404
  for `.mjs` and `application/octet-stream` + `nosniff` for unknown extensions:
  `imm0008e.pdf` opened to `data-state=ready` with zero failed or `.mjs`
  requests. Full suite re-run: **52/52 passed** serial (1.5m).

Static printed PDFs are raster images (text not selectable/searchable); this is
the expected trade-off for a flattened, field-free static copy. Manual Windows
Save As dialog/Acrobat Reader/Narrator/200% zoom verification remains
**NOT VERIFIED** as above.

## Smooth-scroll A14 - final QA (frozen build, port 4173)

QA worker task `task_711c22f07d53`, worker dispatch `ctx_8b300f5fa157`.
Only files under `qa/` were written (`qa/tests/16-smooth-scroll.spec.js`,
this report and `qa/evidence/smooth-scroll-4173/`); `src/`, `docs/`, package
files and `dist/` were only read and hashed - no rebuild, no source change.

### Build under test and manifest verification

- Commit under test: **`2ebc36f`** "Add Acrobat-style wheel/trackpad page
  navigation (spec A14)" (John-dev touched only `src/main.js` and
  `src/styles.css`; David-dev engine audit closed with no `src/pdf.js` change).
- Workspace dist: **55 files, 4,603,493 bytes**, byte-identical before and
  after every run (the two 55-line manifests are equal; `Compare-Object`
  reported no differences).
- Served URL: **`http://127.0.0.1:4173/`** (the coordinator's preview). The
  old 4183 preview was ignored; 4399/4400/4413/4463/5199 were not used.
- Full served-manifest comparison: every one of the 55 dist files was fetched
  over HTTP and SHA-256-compared with the local dist manifest using
  `qa/scripts/verify-served-manifest.mjs` **before and after all runs**:
  - `evidence/smooth-scroll-4173/manifest-before.txt`: `files=55 ok=55 bad=0`
  - `evidence/smooth-scroll-4173/manifest-after.txt`: `files=55 ok=55 bad=0`
  - 55 entries compared, 55 matched, 0 mismatches, 0 errors, both times.
- Local dist cross-check with PowerShell `Get-FileHash` over the dist tree:
  54 of 55 files hashed directly; `dist/assets/LICENSE_LIBERATION-BDAqusgQ.`
  (trailing-dot filename) is rejected by Windows path normalization, so it was
  hashed with `node scripts/hash-dir.mjs` ("trailing dots safe"). The complete
  55-entry manifest is identical before and after
  (`dist-manifest-before.txt` / `dist-manifest-after.txt`).
- The three key assets: expected = served before = served after = local before
  = local after, **12/12 MATCH** (`evidence/smooth-scroll-4173/key-asset-hashes.txt`):

  | File | SHA-256 |
  | --- | --- |
  | `dist/index.html` | `3ad2669397c01c1b467bef0428f1783ce153794f2f5f6af6a68c734f35f409dd` |
  | `dist/assets/index-DF4temgV.js` | `d38468dc58a5fba6433960100b459e8f874ba149580e47564b648f1081ac7875` |
  | `dist/assets/index-BazepUFh.css` | `bd683a3a6b09f367fa3ab86de443c59c113a78a930f944e68a79741c2bf7dfe2` |

### New spec: `qa/tests/16-smooth-scroll.spec.js` (7 tests)

Covers `docs/spec.md` A14 including the momentum and reversal addendum. All
assertions are on behaviour (page-number input value, `of <n>` total, the
single current-page surface, the painted canvas, the `#dirtyBadge`, the
computed page animation), never on animation frames.

Determinism (no fixed sleeps, no flaky timing):

- One deliberate gesture is a single `mouse.wheel` of 120 normalised units
  (deltaMode 0) over `#viewerRegion`, picked at a point that is not over a
  self-scrolling control; `src/main.js` needs 40 units for a turn
  (`WHEEL_TURN_THRESHOLD`).
- Every helper waits the app's 150 ms wheel-silence gap
  (`WHEEL_GESTURE_GAP_MS`) using the in-page `performance.now()` clock
  measured from the dispatch itself, so the next gesture always starts with
  `lockDir`/`prevLockDir` released; no-op checks additionally cover the 60 ms
  `WHEEL_FLUSH_DELAY_MS` flush window plus a render margin (about 710 ms
  observed window) before asserting the page did not move.
- Page changes are awaited through the page-number input, which `goToPage()`
  updates only after its awaited render, plus `expectSinglePageSurface()`
  (exactly one canvas and one annotation layer) and `waitForCanvasRendered()`.
- Every value written to the page-number input is recorded by hooking
  `HTMLInputElement.prototype.value` for that element (consecutive identical
  writes collapsed, since `goToPage()` and `syncControls()` both write), so
  "exactly one page per gesture / no skipped or stuck pages" is asserted from
  the exact value sequence.
- Momentum bursts and immediate reversals are dispatched as synthetic
  `WheelEvent`s inside one page task: the gap between two CDP round trips is
  not guaranteed to stay below the 150 ms gesture gap, so it cannot express
  "immediately" deterministically. Deliberate gestures use the real
  `mouse.wheel` input path.

### Exact commands (from `E:\AI-playground\PDFReader\qa`, PowerShell)

1. The new spec, serial:

   ```powershell
   $env:APP_URL='http://127.0.0.1:4173/'; npx playwright test --config tests/playwright.config.js --workers=1 --reporter=list tests/16-smooth-scroll.spec.js
   ```

   Output: `Running 7 tests using 1 worker` ... **`7 passed (16.5s)`**;
   **0 failed, 0 skipped**. Log: `evidence/smooth-scroll-4173/smooth-scroll-spec.txt`.

2. Complete suite, serial:

   ```powershell
   $env:APP_URL='http://127.0.0.1:4173/'; npx playwright test --config tests/playwright.config.js --workers=1 --reporter=list
   ```

   Output: `Running 59 tests using 1 worker` ... **`59 passed (1.6m)`**;
   **0 failed, 0 skipped** (52 existing tests + the 7 new ones). Log:
   `evidence/smooth-scroll-4173/complete-suite.txt`.

3. Collection check:

   ```powershell
   $env:APP_URL='http://127.0.0.1:4173/'; npx playwright test --config tests/playwright.config.js --list
   ```

   Output: `Total: 59 tests in 16 files`. Log:
   `evidence/smooth-scroll-4173/test-list.txt`.

4. Manifest verification (before all runs and again after all runs):

   ```powershell
   node scripts/hash-dir.mjs ../dist > evidence\smooth-scroll-4173\dist-manifest-before.txt
   node scripts\verify-served-manifest.mjs http://127.0.0.1:4173/ evidence\smooth-scroll-4173\manifest-sha.txt evidence\smooth-scroll-4173\manifest-before.txt
   # after all runs:
   node scripts/hash-dir.mjs ../dist > evidence\smooth-scroll-4173\dist-manifest-after.txt
   node scripts\verify-served-manifest.mjs http://127.0.0.1:4173/ evidence\smooth-scroll-4173\manifest-sha.txt evidence\smooth-scroll-4173\manifest-after.txt
   ```

   Output (both times): `files=55 ok=55 bad=0`.

The raw logs include only Node's harmless `NO_COLOR`/`FORCE_COLOR` warning on
stderr; it is not a test failure.

### Per-case results (7/7 passed; failures: none; durations from the complete-suite run)

| # | A14 case | Result and what was asserted |
| --- | --- | --- |
| 1 | Fit-to-window: one page per deliberate gesture, no-ops at both ends | **passed (3.1s)** - wheel-down advanced 1 to 2 to 3, further wheel-down at page 3 was a no-op, wheel-up stepped 3 to 2 to 1, wheel-up at page 1 was a no-op; recorded page-value sequence exactly `1,2,3,2,1`; after every turn the page-number input and `of 3` matched and exactly one canvas + annotation layer were visible |
| 2 | Zoomed page taller than the viewer | **passed (2.2s)** - zoomed in until the page overflowed the viewer by at least 300 px (150% in this build: 1188 px page vs 839 px viewer, 417 px overflow, measured by the design probes); a mid-page wheel raised `scrollTop` without turning the page; scrolling reached the bottom edge with the page still 1; one edge gesture turned to page 2; a mid-page wheel-up only scrolled back up; one edge gesture at the top turned back to page 1; sequence `1,2,1` |
| 3 | Edit preservation across a wheel round trip | **passed (1.1s)** - typed `Wheel A14` into Full name on page 1 and committed it, wheel-turn to page 2 and back; the value and the `#dirtyBadge` were still intact; sequence `1,2,1` |
| 4 | Self-scrolling controls guard | **passed (4.2s)** - wheeling over the `Interests` list box, over the page-number input, and over the XFA `Family Name` multiline textarea (`samples/xfa_filled_unsigned.pdf`, 7 pages) never changed the page; the page-value sequence stayed `1` in all three cases; single-page surface held for AcroForm and XFA |
| 5 | Reduced motion | **passed (995ms)** - `emulateMedia({ reducedMotion: 'reduce' })`, `matchMedia('(prefers-reduced-motion: reduce)')` reported true; wheel turned 1 to 2 and back to 1 with `.wheel-turn` present and `animation-name: none` on the page (no page-turn animation); sequence `1,2,1` |
| 6 | Momentum tail after render | **passed (1.4s)** - one opening wheel plus a decaying 40 ms tail that kept firing until at least six events had fired with at least two of them after the page change had rendered; the final page stayed 2, no tail event ever displayed another page, and the recorded sequence was exactly `1,2` (no skipped pages from residual momentum) after the gesture gap and flush window expired |
| 7 | Immediate direction reversal | **passed (2.2s)** - down-then-immediately-up in a single page task gave `1,2,1`; the reverse sequence (deliberate wheel-down to page 2, then up-then-immediately-down in one task) gave `1,2,1,2,1,2`; each reversal turned exactly one page back with no skipped or stuck pages and ended on the expected page |

Totals: standalone spec **7 passed (16.5s)**; complete serial suite
**59 passed (1.6m)**; **0 failures, 0 skips** in both.

Failure during development (QA test only; no app, build or source change): the
first draft of case 4 called `waitForCanvasRendered()` on the pure dynamic XFA
page, whose `pdf-canvas` is intentionally blank (XFA content is drawn in the
`.xfaLayer` HTML overlay), so the helper timed out after 20 s. It was replaced
with `expectSingleXfaPageSurface()`, after which the spec passed 7/7 and the
full suite 59/59. `smooth-scroll-spec.txt` is the passing re-run; the failing
draft run was overwritten by it.

### Manual status (NOT VERIFIED)

- **Acrobat Reader: NOT VERIFIED.** No Acrobat Reader session was run for this
  task; wheel navigation was verified only in the automated browser.
- **Narrator: NOT VERIFIED.** No Windows Narrator session was run.
- **200% browser zoom: NOT VERIFIED.** The automated in-app zoom test (case 2)
  passed, but no manual 200% *browser*-zoom check was performed.

### Evidence files (smooth-scroll-4173)

All under `qa/evidence/smooth-scroll-4173/`:

- `smooth-scroll-spec.txt` - raw log of the 7-test spec run (`7 passed (16.5s)`).
- `complete-suite.txt` - raw log of the complete serial suite (`59 passed (1.6m)`).
- `manifest-before.txt`, `manifest-after.txt` - all 55 served files fetched and
  compared (`files=55 ok=55 bad=0` both times).
- `dist-manifest-before.txt`, `dist-manifest-after.txt` - the local 55-file
  dist manifest (identical before/after), `manifest-sha.txt` - the input used
  by the served-manifest check.
- `key-asset-hashes.txt` - expected vs served vs local comparison of the three
  key assets (12/12 MATCH).
- `test-list.txt` - collection (`Total: 59 tests in 16 files`).
- `probe.mjs`, `probe-scroll.mjs`, `probe-scroll2.mjs`, `probe-fit.mjs` -
  read-only design probes used to derive the gesture-gap, fit-overflow and
  zoom-overflow measurements before writing the spec; they are not part of the
  suite.
