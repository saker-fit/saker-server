import React from 'react';
import { UtensilsCrossed } from 'lucide-react';
import MigrateInstructionPage, { Step, Tip } from './MigrateInstructionPage';

const MigrateMyFitnessPalPage: React.FC = () => (
    <MigrateInstructionPage
        title="MyFitnessPal"
        subtitle="Export your nutrition and progress from MyFitnessPal and import them into Saker."
        accentColor="blue"
        icon={<UtensilsCrossed className="w-8 h-8 text-blue-400" />}
        fileFormat=".zip or .csv"
    >
        <Step number={1} title="Open Nutrition or Progress">
            <p>
                In the MyFitnessPal app, open the <strong className="text-builder-text">Nutrition</strong> or <strong className="text-builder-text">Progress</strong> screen and tap
                <strong className="text-builder-text">Export</strong>.
            </p>
            <Tip>
                MyFitnessPal only offers this export to its Premium members.
            </Tip>
        </Step>

        <Step number={2} title="Choose the dates">
            <p>
                Pick a date range that covers everything you want to bring.
            </p>
        </Step>

        <Step number={3} title="Download the files">
            <p>
                MyFitnessPal emails you a link. Open the email on a computer and download the
                files.
            </p>
        </Step>

        <Step number={4} title="Import into Saker">
            <p>
                Open the <strong className="text-builder-text">Migrate to Saker</strong> page and drop the ZIP, or the Nutrition and Measurement files from it, into the upload area. Saker
                recognizes it on its own.
            </p>
            <Tip>
                Importing the same file again adds nothing, so it is safe to retry.
            </Tip>
        </Step>

        <div className="mt-8 rounded-xl border border-builder-border bg-builder-surface/30 p-6">
            <h3 className="text-sm font-semibold text-builder-text mb-3">What comes across</h3>
            <ul className="space-y-2 text-xs text-builder-muted">
                <li className="flex items-start gap-2">
                    <span className="mt-1.5 w-1.5 h-1.5 shrink-0 rounded-full bg-blue-400" />
                    Each meal as one entry with its calories, protein, carbs and fat. MyFitnessPal does not export the foods in a meal
                </li>
                <li className="flex items-start gap-2">
                    <span className="mt-1.5 w-1.5 h-1.5 shrink-0 rounded-full bg-blue-400" />
                    Fiber, sugar, sodium, cholesterol, potassium and types of fat
                </li>
                <li className="flex items-start gap-2">
                    <span className="mt-1.5 w-1.5 h-1.5 shrink-0 rounded-full bg-blue-400" />
                    Your weigh-ins, on days that have none in Saker yet. Saker asks whether they are pounds or kilograms
                </li>
            </ul>
        </div>
    </MigrateInstructionPage>
);

export default MigrateMyFitnessPalPage;
