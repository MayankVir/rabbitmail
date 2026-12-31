import { permanentRedirect } from "next/navigation";

// The redesign preview became the home page; old links to /landing2 land there.
export default function Landing2Page() {
  permanentRedirect("/");
}
