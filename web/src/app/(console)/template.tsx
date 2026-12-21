import { FadeIn } from "@/components/motion";

/** Re-mounts on every console navigation, so each page fades in. */
export default function ConsoleTemplate({ children }: { children: React.ReactNode }) {
  return <FadeIn>{children}</FadeIn>;
}
