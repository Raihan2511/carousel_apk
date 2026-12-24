// Every template, by family, in the order the gallery shows them.

import type { TemplateFamily, TemplateSpec } from "../types";
import { BEFORE_AFTER_TEMPLATES } from "./beforeAfter";
import { DUMP_TEMPLATES } from "./dump";
import { MINIMAL_TEMPLATES } from "./minimal";
import { PANORAMA_TEMPLATES } from "./panorama";
import { STEPS_TEMPLATES } from "./steps";
import { TRAVEL_TEMPLATES } from "./travel";

export const FAMILIES: readonly { family: TemplateFamily; label: string }[] = [
  { family: "dump", label: "Photo dump" },
  { family: "travel", label: "Travel" },
  { family: "panorama", label: "Panorama" },
  { family: "beforeAfter", label: "Before / After" },
  { family: "steps", label: "Step by step" },
  { family: "minimal", label: "Minimal & film" },
];

export const TEMPLATES: readonly TemplateSpec[] = [
  ...DUMP_TEMPLATES,
  ...TRAVEL_TEMPLATES,
  ...PANORAMA_TEMPLATES,
  ...BEFORE_AFTER_TEMPLATES,
  ...STEPS_TEMPLATES,
  ...MINIMAL_TEMPLATES,
];
