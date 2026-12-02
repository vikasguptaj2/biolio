import { GuideSection,PortfolioGuide } from "@/components/marketing/portfolio-guide";

export default function FaqPage() {
  return <PortfolioGuide title="Portfolio questions" intro="A quick guide to publishing, sharing and managing your Biolio website.">
    <GuideSection title="When does my link go live?">Your site starts as a private draft. Add content, preview it in the website editor, then choose Publish. Copy the live link from the editor. Publish again when you want visitors to see later edits.</GuideSection>
    <GuideSection title="Where does an uploaded image appear?">Upload in a profile, cover, gallery, collaboration or journal field to use it there. Images uploaded in the Media library stay in the library until you choose Place on site and attach them to your draft.</GuideSection>
    <GuideSection title="Can I include video?">Paste a public video link into a project. Supported players appear in the portfolio, and other supported links open on the original platform. Keep the source video accessible to your visitors.</GuideSection>
    <GuideSection title="Do visitors need an account?">Visitors can open your published portfolio, read your articles, share your link and send business inquiries without signing in.</GuideSection>
    <GuideSection title="Can I take my site offline?">Choose Unpublish in the website editor. Your draft stays in your dashboard and can be published again later.</GuideSection>
  </PortfolioGuide>;
}
