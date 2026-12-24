// Photos for the template tests: the core's synthetic fixture images, so what
// the tests build can also be rendered by the core (`render_fixture`).

import type { ImageSource } from "../editor/layerOps";

const FIXTURE_PHOTOS: readonly ImageSource[] = [
  { asset: "f7a5c13bcd5133aa59a046d56311fbbb27c830767866bb4e5d16270e4afa3b10", width: 960, height: 720 },
  { asset: "f03e2df632f8140eb321b6785508b50c720f827fbae025a6894b6d3011632129", width: 400, height: 300 },
  { asset: "5b9afffd996082ff06ce98e7c9c87c9ac8df7e05f8bc7fb39bb1d36d3e8bb96d", width: 256, height: 256 },
  { asset: "b47bb548d21915752d0f075ca6bda6fe2a7872eecc59d3fb332ee9da5a6838a1", width: 512, height: 256 },
];

/** `n` photos, the fixtures in turn. */
export const testPhotos = (n: number): ImageSource[] =>
  Array.from({ length: n }, (_, i) => FIXTURE_PHOTOS[i % FIXTURE_PHOTOS.length]);
