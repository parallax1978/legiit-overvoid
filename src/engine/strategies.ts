/**
 * Decision strategies the engine calls. Production uses these defaults. The simulation's broken variants
 * replace them only inside the test harness, to prove the judge catches a bad product.
 */
import { select as defaultSelect } from "../core/priority";

export interface Strategies {
  select: typeof defaultSelect;
  /** Whether validated lessons are applied to new work orders. */
  applyLessons: boolean;
  /** Direction of learning feedback (1 = normal, -1 = inverted, for the inverted-feedback test). */
  feedbackSign: 1 | -1;
}

export const defaultStrategies: Strategies = { select: defaultSelect, applyLessons: true, feedbackSign: 1 };
