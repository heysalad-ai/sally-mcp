import { ToolError } from "../upstream";
import type { GrocerId, UsGrocer } from "./types";
import { kroger } from "./kroger";

const grocers = { kroger } satisfies Record<GrocerId, UsGrocer>;

export function getGrocer(id: GrocerId): UsGrocer {
  switch (id) {
    case "kroger":
      return grocers.kroger;
    default: {
      const unknown: never = id;
      throw new ToolError(
        "UNKNOWN_GROCER",
        `Unsupported grocer: ${String(unknown)}`,
      );
    }
  }
}
