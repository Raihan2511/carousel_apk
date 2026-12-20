# Market and platform research (2026-12-20)

This is the evidence behind the product decisions in [PLAN.md](PLAN.md) §3 and §10. Three web
research passes ran on 2026-12-20: competitors, platform rules and trends, and user complaints.
Prices are US App Store prices on that date. Where a claim is weak or two sources disagree,
this says so.

## 1. Competitors

| App | Seamless across slides | Max slides | Price (US App Store) | Notes |
|---|---|---|---|---|
| SCRL | yes, freeform + grid | 20 | Premium, $4.99/wk up to $79.99 | Android version exists. "SCRL" is a US trademark (Appostrophe AB, serial 87664272), so we don't use the name or anything close to it |
| Unfold (Squarespace) | templates | — | Plus $2.99/mo or $19.99/yr; Pro $12.99/mo | free exports have a watermark; account now required |
| Panoslice | yes | 10 | $4.99/wk up to $44.99/yr | rated 3.1 on Android vs 4.29 on iOS |
| PANO Carousel | yes, freeform | 10 | $5.99–7.99/wk, $59.99/yr | auto-scrolling panorama video export |
| Canva | multi-page, no seamless editor | — | Pro $18/mo | Image Splitter app |
| InShot / Picsart | collage only | — | $19.99–83.99/yr | no carousel splitting |
| Meta Edits | yes (added Oct 2026) | ? | free | **iOS only, Android "coming soon"**. Two press reports; Meta hasn't confirmed |
| Postfolio | 3:4 grid crop | ? | one-time Pro | nearest "no account / no watermark" rival, very few ratings |

Instagram's own Layout app was shut down on 29 May 2024.

What nearly every app has: grid collage, text, stickers, filters and film presets, several
aspect ratios, and a watermarked or locked free tier. Only a few have a true seamless canvas,
a swipe preview, a panning-video export, or a one-time price. We found none that is free,
offline, watermark-free and supports 20 slides on Android. That last point is our own reading
of the sweep, not a sourced fact.

Sources: apps.apple.com listings for each app (ids 1289057196, 1247275033, 1592547810,
1433880640, 997362197, 587366035); https://techcrunch.com/2025/04/22/meta-releases-its-capcut-rival-edits-globally;
https://t2online.in/tech/tech-news/edits-adds-carousel-tool-that-mixes-photos-and-videos-on-one-canvas/2008516;
https://trademarks.justia.com/owners/appostrophe-ab-4849125;
https://about.instagram.com/blog/announcements/introducing-layout-photo-app-from-instagram

## 2. Platform rules

| Fact | Confidence | Source |
|---|---|---|
| Instagram carousels allow up to 20 items, photos and video mixed | confirmed | socialmediatoday.com/news/instagram-expands-carousels-to-20-frames/723792 (Aug 2024) |
| 3:4 photos (1080×1440) allowed in posts and carousels since 29 May 2025 | confirmed, but disputed for carousels: Kapwing says anything taller than 4:5 is cropped. **We check this on a real phone** | 9to5mac.com/2025/05/29/instagram-changes-standard-photo-aspect-ratio |
| The first slide sets every slide's shape | likely | kapwing.com/resources/how-to-post-multiple-images-with-different-sizes-to-instagram |
| Meta's publishing API still caps feed images at 4:5 | search snippets only | superprofile.bio/guides/instagram-carousel-size |
| Profile grid thumbnails went tall in Jan 2025: 3:4, centre crop, with "Adjust preview". Large mosaic grids broke | likely (Buffer says 4:5) | socialmediatoday.com/news/instagram-updates-profile-grid-vertical-thumbnails/737777 |
| Photo carousels can have music | confirmed | techcrunch.com/2023/08/11/instagram-will-now-let-you-add-music-to-photo-carousels |
| A carousel scrolled past can come back showing slide 2 | likely | uppbeat.io/blog/creator-news/whats-working-on-instagram-right-now-carousels-and-sends-says-adam-mosseri |
| TikTok Photo Mode: up to 35 photos, 9:16 (1080×1920), with music | likely | buffer.com/resources/tiktok-carousel |
| Threads carousels: 2–20 items | confirmed | developers.facebook.com/docs/threads/posts |
| Reels: up to 3 min, 9:16 recommended | confirmed / likely | socialmediatoday.com/news/instagram-officially-expands-reels-length-to-3-minutes/737766 |

## 3. Engagement (check each study's method before quoting it)

- **Socialinsider, 2026:** 67.5M brand posts, engagement measured against followers.
  Carousels 0.55%, Reels 0.52%, images 0.37%. https://www.socialinsider.io/blog/instagram-carousel-research
- **Buffer, 2024:** 4M+ posts from Buffer users. Carousels get 1.12× the engagement of Reels;
  Reels get 1.36× the reach of carousels. https://buffer.com/resources/instagram-reach-engagement-analysis/
- **Metricool, 2026:** 24.4M posts. Carousels get 9× the saves of single images, and
  single-image engagement fell 46% in a year. https://metricool.com/press-release-instagram-study-2026/

Evidence for styles is weak. Photo dumps have official support: Instagram tied the 20-slide
limit to them. Panorama reveals, before/after and step-by-step text carousels have only vendor
evidence. Film and polaroid looks are a matter of taste.

## 4. What users complain about

We pulled 552 recent US App Store reviews of SCRL, Unfold, SwipeMix, ChicPosts, PANO, PanoCut,
Panoslice and SWVY, and tagged the 304 rated 3 stars or lower by keyword. Tags overlap, so
treat the counts as relative. Reddit was blocked, and Google Play showed only 1–3 reviews per
app.

| Complaint | ~Reviews | What we do about it |
|---|---|---|
| Paywalls, surprise trial charges | 116 | 100% free, no in-app purchases |
| Crashes and freezes | 74 | bounded memory, Rust core (Phase 0, P0-5) |
| Lost work | 34 | atomic autosave + crash recovery (P0-11) |
| Forced account or Instagram linking | 31 | no account, no internet permission |
| Bad seams, lines, cropping | 23 | pixel-exact seams (T2) + Seam Safe |
| Quality loss | 14 | 1080 px, q92, sRGB ICC, quality report |
| Watermarks | 13 | none |
| No undo | 8 | Phase 1 |

Most requested: custom ratios, snap guides, undo, reliable drafts, crop and rotate, a preview
that matches Instagram, video and music, template search, tablet layout. Reviews also show a
backlash against added AI ("NOT EVERYTHING NEEDS AI", SCRL, Nov 2026), so smart layouts are
rule-based and we don't call them AI.
