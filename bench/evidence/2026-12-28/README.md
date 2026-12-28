# The fixes of 2.0.1 and 1.0.1 on an iPhone

On December 28, 2026, an iPhone with iOS 16.7 and Safari 16.6 ran the builds of 2.0.1 and 1.0.1 next to the published 2.0.0 and 1.0.0. Both were on the same page and used synthetic data. [iphone.json](iphone.json) has all results and the SHA-256 digests of the new modules.

| Check in a normal window | New | Published |
| --- | ---: | ---: |
| Time until an edit from another frame showed, after 30 seconds in another app | 1.0 s | 29.1 s |
| Values missing after opening 20 new localForage stores at once | 0 | 8 |
| DB writes with a file that worked, out of 24 | 24 | 24 |
| String-key writes with a file that worked, out of 7 | 7 | 7 |

- **Another app.** A live query was reading 5,000 rows when the person left the page. iOS suspended it for 29.6 seconds, in the middle of that read. The edit came right after the return. Each version ran once, in the same visit.
- **New stores.** With 1.0.0, 11 of the 20 values were in localStorage.
- **Files.** Safari stores files in a normal window, so these rows show that the new versions still do. The fixes concern private windows. This run does not cover them.
- **Messages of a server.** In 603 streamed responses, a second message followed the headers by up to 4 ms. All of them arrived within 213 ms, with a median of 2 ms. WebKit for Windows can hold such a message back until the next one.

This folder has no timings of single operations.
