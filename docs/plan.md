# Delivery plan

Use [the product contract and acceptance checks](spec.md) as the release criteria. Mike tracks owners, dependencies and evidence for each candidate.

## 1. Agree on interfaces and fixtures

- **John** owns dependencies, UI, integration, Windows launcher and README. Pin matching PDF.js library and worker versions and arrange local asset packaging. Agree with David on the document session interface for open, render, page and zoom changes, dirty state, errors, save and disposal.
- **David** owns rendering and saving. Confirm the selected PDF.js version supports the five widgets, document-level annotation storage and editable serialization. Identify unsupported-document detection gaps early and report them to Mike.
- **Susan** independently prepares a real multipage fixture, reference views, expected field values, source checksum and negative samples for A5. Keep expectations independent of the app's output. Arrange Windows browser and Acrobat Reader access before release testing.

## 2. Build and integrate

John builds the keyboard-accessible toolbar, file selection, status and error presentation, replacement warning and copy download flow. The launcher serves packaged assets on loopback and opens the browser. The README covers setup, offline startup, editing, saving, troubleshooting and limitations.

David renders canvas and annotation layers with the same viewport. Keep field state across redraws, cancel stale renders, capture pending input and serialize the active document with PDF.js. Return copy bytes or a recoverable error. Check unsupported formats before enabling save.

John connects the UI to David's session, builds a candidate and smoke-tests launch, navigation, form editing and download offline. Hand Susan the candidate identifier, exact launch steps and a way to simulate render and save failures.

## 3. Independent QA and release

Susan runs A1 through A13 against the packaged build. Automate the browser round trip in a fresh session and negative cases where practical. Independently check saved field types and values, compare source checksums and perform the Acrobat Reader and Narrator checks. Record environment versions, fixture identifiers, expected and actual results, reproduction steps and evidence for failures.

Mike routes defects to John or David. John rebuilds after fixes and Susan reruns affected checks and the full release suite on the final candidate. Mike releases only after a successful build and passing QA on that same candidate. Missing Acrobat verification or any unrun acceptance check remains pending. Record the approved build, QA report, README and known limitations together.

## Validation work for the same release

1. David owns PDF.js field and document action extraction, the allowlisted interpreter and worker lifecycle. Document the supported helpers, numeric input and operation caps, timeout and counting rules before QA. Provide deterministic boundary and timeout tests. Coordinate with John on field identifiers, editable and formatted values, calculated outputs, rejection messages and warnings.
2. David implements the rules and handlers in the specification, recalculation and PDF persistence. John connects blur, change and pre-save checks to the UI. Wait for the latest results before downloading, preserve invalid edits, link errors to fields across pages and distinguish warnings from rejections. John documents supported behavior, limits and incomplete validation in the README.
3. Susan builds independent browser fixtures for A8 through A13, including document functions, unsupported actions and cross-page dependencies. Compare the saved PDF field values and types with independent expectations and reopen in the browser and Reader. Record warning text, download counts, worker timing and any failures alongside the original regression results.
4. Mike reviews the build, worker isolation evidence and all thirteen checks on the same candidate before release. Include task and dispatch IDs in results sent to Mike.

## XFA milestone and release handoff

The XFA criteria in [the specification](spec.md) supersede blanket rejection in A5. Retain A1 through A13 and all 15 baseline automated tests. Track X1 through X6 separately.

1. **David** owns engine detection, rendering, interactive control binding, dirty state and persistence across navigation and zoom. Expose the active representation, unsupported reasons, hybrid warnings and save eligibility to John. Keep unproven save paths disabled. Provide candidate copies to Susan for independent verification before enabling a path for release.
2. **John** owns the UI, README, launcher and build freeze. Present accessible warnings, dirty indicators and disabled-save reasons. Document supported views and persistence limits. Verify the launcher targets the current build and cleans up its own preview server. Freeze the integrated candidate and give Susan its identifier, asset hashes and launch instructions.
3. **Susan** owns fixtures, QA and the report. Prepare pure dynamic, divergent hybrid, interactive multipage and unsupported cases with reference labels and values. Record X1 through X6, the original acceptance checks and 15 baseline test results against the frozen build. Include reopened values, independent inspection, network evidence and preview port checks. Stop QA servers after testing.
4. **Mike** owns release. Match the QA report to the frozen build, review each enabled save path and verify no stale preview ports remain. Require a new freeze and rerun after changes. Record task and dispatch IDs, limitations and outstanding checks with the release decision.
