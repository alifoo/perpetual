/**
 * On a phone there is one bar at the top, the note's own: the row of tabs goes away, the button that
 * opens the files comes into the note's bar, and Files and Search go to the top of the files.
 */

import { isMobile } from "./keys";

/** As wide as a phone, or as low as one lying down. The same condition is in phone.css. */
export const phone = matchMedia(isMobile ? "(max-width: 600px), (max-height: 500px)" : "not all");

export function phoneBars() {
  const toggle = document.querySelector("#toggle-left") as HTMLElement;
  const panes = document.querySelector(".sidebar-tabs") as HTMLElement;
  const home = document.querySelector(".titlebar-left") as HTMLElement;
  const place = () => {
    if (phone.matches) {
      document.querySelector(".view-header-nav-buttons")?.prepend(toggle);
      document.querySelector("#left")?.prepend(panes);
    } else home.append(panes, toggle);
  };
  phone.addEventListener("change", place);
  place();
}
