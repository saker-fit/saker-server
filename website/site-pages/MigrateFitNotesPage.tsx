import React from 'react';
import { Dumbbell } from 'lucide-react';
import MigrateInstructionPage, { Step, Tip } from './MigrateInstructionPage';

const MigrateFitNotesPage: React.FC = () => (
    <MigrateInstructionPage
        title="FitNotes"
        subtitle="Export your FitNotes workouts as a CSV file and import every set into Saker."
        accentColor="sky"
        icon={<Dumbbell className="w-8 h-8 text-sky-400" />}
        fileFormat=".csv"
    >
        <Step number={1} title="Open Settings in FitNotes">
            <p>
                On Android, open the menu on FitNotes&apos; home screen and tap <strong className="text-builder-text">Settings</strong>.
                On iPhone, look for the CSV export in the app&apos;s settings.
            </p>
        </Step>

        <Step number={2} title="Choose Spreadsheet Export">
            <p>
                Under <strong className="text-builder-text">Data</strong>, tap <strong className="text-builder-text">Spreadsheet Export</strong> and choose <strong className="text-builder-text">Workout</strong>.
            </p>
            <Tip>
                Choose the spreadsheet (CSV), not the backup. Only FitNotes itself can read its backup file.
            </Tip>
        </Step>

        <Step number={3} title="Save or share the file">
            <p>
                Tap <strong className="text-builder-text">Save Export</strong> to keep it on your phone, or <strong className="text-builder-text">Share Export</strong> to send it to
                your computer.
            </p>
        </Step>

        <Step number={4} title="Import into Saker">
            <p>
                Open the <strong className="text-builder-text">Migrate to Saker</strong> page and drop the CSV file into the upload area. Saker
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
                    <span className="mt-1.5 w-1.5 h-1.5 shrink-0 rounded-full bg-sky-400" />
                    Every set with its exercise, weight, reps and notes
                </li>
                <li className="flex items-start gap-2">
                    <span className="mt-1.5 w-1.5 h-1.5 shrink-0 rounded-full bg-sky-400" />
                    Times and distances, kept in the set&apos;s notes
                </li>
                <li className="flex items-start gap-2">
                    <span className="mt-1.5 w-1.5 h-1.5 shrink-0 rounded-full bg-sky-400" />
                    One workout per day at noon, because FitNotes does not export start times
                </li>
            </ul>
        </div>
    </MigrateInstructionPage>
);

export default MigrateFitNotesPage;
