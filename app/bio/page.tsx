import { GuideSection,PortfolioGuide } from "@/components/marketing/portfolio-guide";

export default function BioPage() {
  return <PortfolioGuide title="Build your creator portfolio" intro="Start with your handle and a design. Add the work you want people to discover, then publish when you’re ready.">
    <GuideSection title="Set the first impression">Choose a profile photo and cover, write an introduction and add the links people ask you for most.</GuideSection>
    <GuideSection title="Show your work">Add project images, link videos from the platforms you use, and credit the brands you’ve worked with.</GuideSection>
    <GuideSection title="Keep a journal">Publish articles with their own links. Readers can open a story directly or discover it through your portfolio.</GuideSection>
    <GuideSection title="Hear from visitors">Turn on your inquiry form so a visitor can send a message directly to your creator inbox.</GuideSection>
  </PortfolioGuide>;
}
