import React from 'react';
import { UtensilsCrossed } from 'lucide-react';
import MigrateInstructionPage, { Step, Tip } from './MigrateInstructionPage';

const MigrateCronometerPage: React.FC = () => (
    <MigrateInstructionPage
        title="Cronometer"
        subtitle="Export your food diary and weigh-ins from the Cronometer website and import them into Saker."
        accentColor="amber"
        icon={<UtensilsCrossed className="w-8 h-8 text-amber-400" />}
        fileFormat=".csv"
    >
        <Step number={1} title="Sign in on the Cronometer website">
            <p>
                Open <strong className="text-builder-text">cronometer.com</strong> on a computer and sign in.
            </p>
        </Step>

        <Step number={2} title="Open Export Data">
            <p>
                Go to the <strong className="text-builder-text">Account</strong> tab, find <strong className="text-builder-text">Account Data</strong> and choose <strong className="text-builder-text">Export Data</strong>.
            </p>
        </Step>

        <Step number={3} title="Export your food">
            <p>
                Pick the full date range and export the <strong className="text-builder-text">Food &amp; Recipe Entries</strong>. The file is
                called <strong className="text-builder-text">servings.csv</strong> and has one row per food.
            </p>
            <Tip>
                The Daily Nutrition file only has totals, so Saker asks for this one instead.
            </Tip>
        </Step>

        <Step number={4} title="Export your weight, if you like">
            <p>
                Export <strong className="text-builder-text">Biometrics</strong> as well. Saker reads the weigh-ins in it.
            </p>
        </Step>

        <Step number={5} title="Import into Saker">
            <p>
                Open the <strong className="text-builder-text">Migrate to Saker</strong> page and drop both files into the upload area. Saker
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
                    <span className="mt-1.5 w-1.5 h-1.5 shrink-0 rounded-full bg-amber-400" />
                    Each food with its amount, calories, protein, carbs and fat
                </li>
                <li className="flex items-start gap-2">
                    <span className="mt-1.5 w-1.5 h-1.5 shrink-0 rounded-full bg-amber-400" />
                    Vitamins and minerals, except vitamin A listed in IU, which has no exact conversion
                </li>
                <li className="flex items-start gap-2">
                    <span className="mt-1.5 w-1.5 h-1.5 shrink-0 rounded-full bg-amber-400" />
                    Your weigh-ins, on days that have none in Saker yet
                </li>
            </ul>
        </div>
    </MigrateInstructionPage>
);

export default MigrateCronometerPage;
