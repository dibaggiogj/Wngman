import * as calc from "./calc";
import * as customCalc from "./custom-calc";
import * as densityAlt from "./density-alt";
import * as drillFrac from "./drill-frac";
import * as electrical from "./electrical";
import * as hardware from "./hardware";
import * as interpolator from "./interpolator";
import * as leakRate from "./leak-rate";
import * as magnifier from "./magnifier";
import * as mixRatio from "./mix-ratio";
import * as ruler from "./ruler";
import * as sheetMetal from "./sheet-metal";
import * as spreadAvg from "./spread-avg";
import * as tapClear from "./tap-clear";
import * as timerStopwatch from "./timer-stopwatch";
import * as torque from "./torque";
import * as units from "./units";

export const BUILTIN_TOOL_MODULES = {
  torque,
  units,
  "drill-frac": drillFrac,
  "mix-ratio": mixRatio,
  "leak-rate": leakRate,
  electrical,
  hardware,
  "sheet-metal": sheetMetal,
  "density-alt": densityAlt,
  "custom-calc": customCalc,
  calc,
  interpolator,
  "spread-avg": spreadAvg,
  "tap-clear": tapClear,
  "timer-stopwatch": timerStopwatch,
  magnifier,
  ruler
} as const;
