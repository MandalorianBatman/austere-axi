// Draws what hub-ask.ts asks, as shadcn dialogs; mounted once. Escape and the close button answer "no".
import { useState } from "react";
import type { ReactElement } from "react";
import { useAsk } from "./hub-ask.ts";
import type { Ask } from "./hub-ask.ts";
import { Button } from "@/chrome/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/chrome/ui/dialog";
import { Input } from "@/chrome/ui/input";
import { Textarea } from "@/chrome/ui/textarea";

export function HubDialogs(): ReactElement | null {
  const ask = useAsk((s) => s.ask);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [seen, setSeen] = useState<Ask | null>(null);
  if (ask !== seen) {
    setSeen(ask);
    setError(null);
    if (ask?.kind === "prompt") setText(ask.value);
  }
  if (!ask) return null;
  const close = (): void => {
    if (ask.kind === "confirm") ask.done(false);
    else if (ask.kind === "prompt") ask.done(null);
    useAsk.setState({ ask: null });
  };
  const accept = (): void => {
    if (ask.kind === "confirm") ask.done(true);
    else if (ask.kind === "prompt") {
      if (!text.trim()) {
        setError("Enter a name.");
        return;
      }
      ask.done(text);
    }
    useAsk.setState({ ask: null });
  };
  return (
    <Dialog open onOpenChange={(open) => open || close()}>
      <DialogContent
        showCloseButton={false}
        // Radix returns focus to a trigger; there is none here, so it goes back to what asked, else to the
        // heading of the section it sat in, else to the view.
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          const back = [ask.opener, ask.heading].find((el) => el?.isConnected);
          const target = back ?? document.getElementById("content");
          if (target instanceof HTMLElement) {
            if (target !== ask.opener) target.tabIndex = -1;
            target.focus();
          }
        }}
      >
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            accept();
          }}
        >
          <DialogHeader>
            <DialogTitle>{ask.title}</DialogTitle>
            <DialogDescription>{ask.text}</DialogDescription>
          </DialogHeader>
          {ask.kind === "prompt" ? (
            <div className="grid gap-2">
              <Input
                autoFocus
                aria-label={ask.text}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "prompt-error" : undefined}
                maxLength={ask.maxLength}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  setError(null);
                }}
              />
              {error ? (
                <p id="prompt-error" role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
          ) : null}
          {ask.kind === "text" ? (
            <Textarea
              readOnly
              autoFocus
              rows={4}
              aria-label={ask.title}
              className="font-mono text-sm break-all"
              value={ask.value}
              onFocus={(e) => e.target.select()}
            />
          ) : null}
          <DialogFooter>
            {ask.kind === "text" ? null : (
              <Button type="button" variant="ghost" onClick={close}>
                Cancel
              </Button>
            )}
            <Button
              type="submit"
              variant={ask.kind === "confirm" && ask.danger ? "destructive" : "default"}
            >
              {ask.kind === "text" ? "Done" : ask.action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
