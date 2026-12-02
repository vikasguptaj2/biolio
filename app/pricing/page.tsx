import { GuideSection,PortfolioGuide } from "@/components/marketing/portfolio-guide";

export default function PricingPage() {
  return <PortfolioGuide title="Free portfolio pilot" intro="Creating and publishing your Biolio portfolio is free during the pilot. You can get started without a payment card.">
    <GuideSection title="Included for creators">Choose any of the three portfolio designs. Publish projects, images, linked videos, collaborations and journal articles under your handle.</GuideSection>
    <GuideSection title="Open to visitors">Anyone with your published link can browse your work and send an inquiry when your contact form is enabled.</GuideSection>
    <GuideSection title="Previous purchases">Existing creators can review recorded payments and refunds in their dashboard’s payment history.</GuideSection>
  </PortfolioGuide>;
}
