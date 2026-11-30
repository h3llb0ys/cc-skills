import { fireEvent, screen, within } from "@testing-library/react";

HTMLDialogElement.prototype.showModal ??= function () { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function () { this.removeAttribute("open"); };

export function openDestinationPicker() {
  fireEvent.click(screen.getByRole("button", { name: "Куда присылать" }));
  return within(screen.getByRole("dialog", { name: "Куда присылать" }));
}
