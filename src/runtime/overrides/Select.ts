import { z } from "zod";
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";

// Stock Select has no default to show, so an author's pick could not be named on a card or
// pre-picked on a page. `defaultValue` is appended after the stock props; the stock renderer
// shows whatever is stored (FieldDefaults.tsx stores it).
export const SelectProps = openuiLibrary.components.Select.props.extend({
  defaultValue: z.string().optional(),
});

export const SELECT_DESCRIPTION = "defaultValue names the option you would pick.";
