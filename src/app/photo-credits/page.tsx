import Link from "next/link";
import dishCredits from "@/components/dish-photo-credits.json";

export default function PhotoCreditsPage() {
  return <main className="credits-page"><Link href="/">← Back to Twiggy</Link><h1>Photo credits</h1>
    <p>Food photos are representative and may differ from the meals served.</p>
    <p>Food photography from <a href="https://unsplash.com/license">Unsplash</a>.</p>
    <ul>
      {Object.entries(dishCredits).map(([dish, credit]) => <li key={dish}>
        <a href={credit.source}>{dish}</a> by {credit.artist}
        {credit.licenseUrl ? <> · <a href={credit.licenseUrl}>{credit.license}</a></> : <> · {credit.license}</>}
      </li>)}
      <li><a href="https://commons.wikimedia.org/wiki/File:Gulab_Jamun,_New_Delhi.jpg">Gulab Jamun</a> by Bulbul10</li>
      <li><a href="https://commons.wikimedia.org/wiki/File:Rasmalai-_Indian_dessert.JPG">Rasmalai</a> by Rutvi Mistry</li>
      <li><a href="https://commons.wikimedia.org/wiki/File:Peanut_Chikki.JPG">Peanut Chikki</a> by Zeel Patel</li>
      <li><a href="https://commons.wikimedia.org/wiki/File:Vegetablebiryani.jpg">Vegetable Biryani</a> by ShimaP, <a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0</a></li>
    </ul>
    <p>These three photos are available under <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>. Images are cropped for display.</p>
  </main>;
}
