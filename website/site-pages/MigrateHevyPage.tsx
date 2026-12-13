import React from 'react';
import { Dumbbell } from 'lucide-react';
import MigrateInstructionPage, { Step, Tip } from './MigrateInstructionPage';

const MigrateHevyPage: React.FC = () => (
    <MigrateInstructionPage
        title="Hevy"
        subtitle="Follow these steps to export your complete workout history from Hevy, including all exercises, sets, reps, and weights."
        accentColor="orange"
        icon={<Dumbbell className="w-8 h-8 text-orange-400" />}
        fileFormat=".csv"
    >
        <Step number={1} title="Open the Hevy app">
            <p>
                Launch <strong className="text-builder-text">Hevy</strong> on your phone (iOS or Android)
                or open the web app at <strong className="text-builder-text">hevy.com</strong>.
            </p>
        </Step>

        <Step number={2} title="Go to Settings">
            <p>
                Tap your <strong className="text-builder-text">profile icon</strong> in the bottom-right corner,
                then tap the <strong className="text-builder-text">gear icon (⚙️)</strong> in the top-right to open Settings.
            </p>
        </Step>

        <Step number={3} title='Select "Export Data"'>
            <p>
                Scroll down in Settings and tap <strong className="text-builder-text">Export Data</strong>.
                Hevy will prepare a CSV file containing your full workout history.
            </p>
        </Step>

        <Step number={4} title="Download the CSV file">
            <p>
                Tap <strong className="text-builder-text">Export</strong> and save the generated
                <strong className="text-builder-text"> .csv</strong> file to your device. If you're on
                mobile, you can share or save it to your Files app.
            </p>
            <Tip>
                If you're on mobile, email the file to yourself or AirDrop / share it to your
                computer for easy upload.
            </Tip>
        </Step>

        <Step number={5} title="Import into Saker">
            <p>
                Head to the <strong className="text-builder-text">Migrate to Saker</strong> page and
                drag &amp; drop the CSV file into the upload area or click to browse. Saker will
                automatically detect it as a Hevy export and parse your workouts.
            </p>
        </Step>

        {/* Data included summary */}
        <div className="mt-8 rounded-xl border border-builder-border bg-builder-surface/30 p-6">
            <h3 className="text-sm font-semibold text-builder-text mb-3">What's included in your export</h3>
            <ul className="grid grid-cols-2 gap-2 text-xs text-builder-muted">
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-orange-400" />
                    Workout names &amp; dates
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-orange-400" />
                    Exercise names
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-orange-400" />
                    Sets, reps &amp; weight
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-orange-400" />
                    Workout duration
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-orange-400" />
                    Workout notes
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-orange-400" />
                    Distance &amp; duration sets
                </li>
            </ul>
        </div>
    </MigrateInstructionPage>
);

export default MigrateHevyPage;
