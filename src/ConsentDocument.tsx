import { useRef, useState } from "react";
import { InfoDialog } from "./InfoDialog";
import "./profile-flows.css";

/**
 * A document the consent line on profile creation names, as an inline button that opens it in a
 * dialog inside the wallet, on the recovery phrase dialog's layer (InfoDialog.tsx). Its name is the
 * button's only text and the dialog's title. The dialog has no text yet and one I agree button that
 * closes it; agreeing is still Continue. The button is `type="button"`, since the consent line sits
 * inside the step's form, and the dialog renders outside that form, on the document body.
 */
export function ConsentDocumentButton({ name }: { name: "Terms of Use" | "Privacy Notice" }) {
  const button = useRef<HTMLButtonElement>(null);
  // Set while the dialog is open: the theme of the page around the button, which the dialog takes,
  // since it renders outside that page.
  const [opened, setOpened] = useState<{ theme: string | undefined } | null>(null);
  return <>
    <button ref={button} type="button" className="profile-consent-link" aria-haspopup="dialog" onClick={() => setOpened({ theme: button.current?.closest("[data-theme]")?.getAttribute("data-theme") ?? undefined })}>{name}</button>
    {opened && <InfoDialog title={name} closeLabel="I agree" className="consent-document-dialog" theme={opened.theme} returnFocus={button} onClose={() => setOpened(null)} />}
  </>;
}
