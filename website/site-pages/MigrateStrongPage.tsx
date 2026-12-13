import React from 'react';
import { Dumbbell } from 'lucide-react';
import MigrateInstructionPage, { Step, Tip } from './MigrateInstructionPage';

const MigrateStrongPage: React.FC = () => (
    <MigrateInstructionPage
        title="Strong"
        subtitle="Follow these steps to export your complete workout history from the Strong app, including exercises, RPE, and duration."
        accentColor="purple"
        icon={<Dumbbell className="w-8 h-8 text-purple-400 rotate-90" />}
        fileFormat=".csv"
    >
        <Step number={1} title="Open the Strong app">
            <p>
                Launch <strong className="text-builder-text">Strong</strong> on your phone (iOS or Android).
            </p>
        </Step>

        <Step number={2} title="Go to Settings">
            <p>
                Tap the <strong className="text-builder-text">gear icon (⚙️)</strong> or navigate to
                <strong className="text-builder-text"> Settings</strong> from the bottom tab bar or side menu,
                depending on your device.
            </p>
        </Step>

        <Step number={3} title='Select "Export Workout Data"'>
            <p>
                In Settings, find and tap <strong className="text-builder-text">Export Workout Data</strong>.
                Strong will generate a CSV file of your entire training history.
            </p>
            <Tip>
                On some versions of Strong, this option may be labeled
                <strong className="text-builder-text"> "Export Data"</strong> or found under a
                <strong className="text-builder-text"> "Data"</strong> sub-menu.
            </Tip>
        </Step>

        <Step number={4} title="Save the CSV file">
            <p>
                Strong will prompt you to share or save the <strong className="text-builder-text">.csv</strong> file.
                Save it to your device's Files app, or share it to your computer via email, AirDrop, or a cloud service.
            </p>
        </Step>

        <Step number={5} title="Import into Saker">
            <p>
                Go to the <strong className="text-builder-text">Migrate to Saker</strong> page and
                drag &amp; drop the CSV file into the upload area or click to browse. Saker will
                automatically recognize it as a Strong export and parse your workouts.
            </p>
        </Step>

        {/* Data included summary */}
        <div className="mt-8 rounded-xl border border-builder-border bg-builder-surface/30 p-6">
            <h3 className="text-sm font-semibold text-builder-text mb-3">What's included in your export</h3>
            <ul className="grid grid-cols-2 gap-2 text-xs text-builder-muted">
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-purple-400" />
                    Workout names &amp; dates
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-purple-400" />
                    Exercise names
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-purple-400" />
                    Sets, reps &amp; weight
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-purple-400" />
                    Workout duration
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-purple-400" />
                    RPE values
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-purple-400" />
                    Exercise notes
                </li>
            </ul>
        </div>
    </MigrateInstructionPage>
);

export default MigrateStrongPage;
