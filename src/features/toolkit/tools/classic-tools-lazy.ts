import * as calc from "./calc";
import * as drillFrac from "./drill-frac";
import * as electrical from "./electrical";
import * as interpolator from "./interpolator";
import * as leakRate from "./leak-rate";
import * as magnifier from "./magnifier";
import * as mixRatio from "./mix-ratio";
import * as ruler from "./ruler";
import * as spreadAvg from "./spread-avg";
import * as tapClear from "./tap-clear";
import * as timerStopwatch from "./timer-stopwatch";
import * as torque from "./torque";
import * as units from "./units";

export const BUILTIN_TOOL_MODULES = {
  calc,
  torque,
  units,
  "drill-frac": drillFrac,
  "tap-clear": tapClear,
  "leak-rate": leakRate,
  "mix-ratio": mixRatio,
  interpolator,
  "spread-avg": spreadAvg,
  electrical,
  "timer-stopwatch": timerStopwatch,
  magnifier,
  ruler
} as const;
