import { ToolError } from "../upstream";
import type { GrocerId, UsGrocer } from "./types";
import { aldi } from "./aldi";
import { kroger } from "./kroger";
import { walmart } from "./walmart";

const grocers = { kroger, walmart, aldi } satisfies Record<GrocerId, UsGrocer>;

export function getGrocer(id: GrocerId): UsGrocer {
  switch (id) {
    case "kroger":
      return grocers.kroger;
    case "walmart":
      return grocers.walmart;
    case "aldi":
      return grocers.aldi;
    default: {
      const unknown: never = id;
      throw new ToolError(
        "UNKNOWN_GROCER",
        `Unsupported grocer: ${String(unknown)}`,
      );
    }
  }
}
