import type { Metadata } from "next";
import { VoiceStudio } from "./VoiceStudio";

export const metadata: Metadata = {
  title: "Studio",
  description:
    "Turn a voice recording into an expressive, caption-led visual story.",
};

export default function Home() {
  return <VoiceStudio />;
}
