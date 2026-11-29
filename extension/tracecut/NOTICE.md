# TraceCut integration provenance

Source: the user-provided TraceCut 2.0.3 extension archive. Original feature code and project name are retained. This copy is adapted to run inside Captae, under its existing Manifest V3 service worker and install/update lifecycle.

Archive SHA-256: `813c104bb172f0a962bb7ec03b2491bd677726fc8d3f58ad9072a7408cad6ba7`.

Changes: namespaced script/resource paths; ESM worker entry; protocol separation from Captae messages; a factory for shared platform-media helpers in worker/offscreen contexts; originating-tab selection when the popup is opened as a workspace tab; a Captae extractor-failure retry entry. The original localhost updater is excluded because Captae owns updates. No localhost TraceCut service is required.

Share-page parsing includes adaptations from parse-video-py f22d7eb, copyright 2024 wujunwei928, MIT; the complete notice remains in `local-service/LICENSE-upstream`.

Browser downloads and TraceCut collection records remain local to the browser. Real login, private-content restrictions and CAPTCHA requirements are not removed.
