import React from 'react';
import { UtensilsCrossed } from 'lucide-react';
import MigrateInstructionPage, { Step, Tip } from './MigrateInstructionPage';

const MigrateMacroFactorPage: React.FC = () => (
    <MigrateInstructionPage
        title="MacroFactor"
        subtitle="Follow these steps to export your nutrition logs from MacroFactor. The export is an Excel (.xlsx) file. Saker accepts it directly."
        accentColor="emerald"
        icon={<UtensilsCrossed className="w-8 h-8 text-emerald-400" />}
        fileFormat=".xlsx"
    >
        <Step number={1} title="Open MacroFactor">
            <p>
                Launch <strong className="text-builder-text">MacroFactor</strong> on your phone (iOS or Android).
            </p>
        </Step>

        <Step number={2} title='Open the "More" menu'>
            <p>
                Tap the <strong className="text-builder-text">hamburger menu (☰)</strong>, labeled
                <strong className="text-builder-text"> More</strong>, in the bottom tab bar.
            </p>
        </Step>

        <Step number={3} title='Tap "Data Export"'>
            <p>
                Under <strong className="text-builder-text">Data Management</strong>, tap
                <strong className="text-builder-text"> Data Export</strong>.
            </p>
        </Step>

        <Step number={4} title='Go to the "Granular Export" tab'>
            <p>
                Inside Data Export, switch to the <strong className="text-builder-text">Granular Export</strong> tab
                at the top of the screen.
            </p>
        </Step>

        <Step number={5} title="Select All and Export">
            <p>
                Tap <strong className="text-builder-text">Select All</strong> to include all available data,
                then tap <strong className="text-builder-text">Export</strong>. MacroFactor will generate
                your data file.
            </p>
            <Tip>
                Saker accepts the <strong className="text-builder-text">.xlsx</strong> file directly, no conversion needed.
            </Tip>
        </Step>

        <Step number={6} title="Save the .xlsx file">
            <p>
                When prompted, save the <strong className="text-builder-text">.xlsx</strong> file to your device,
                or share it to your computer via email, AirDrop, or a cloud service like Google Drive or iCloud.
            </p>
        </Step>

        <Step number={7} title="Import into Saker">
            <p>
                Head to the <strong className="text-builder-text">Migrate to Saker</strong> page and
                drag &amp; drop the <strong className="text-builder-text">.xlsx</strong> file into the upload area
                or click to browse. Saker will automatically detect it as a MacroFactor export
                and parse your nutrition logs.
            </p>
        </Step>

        {/* Data included summary */}
        <div className="mt-8 rounded-xl border border-builder-border bg-builder-surface/30 p-6">
            <h3 className="text-sm font-semibold text-builder-text mb-3">What's included in your export</h3>
            <ul className="grid grid-cols-2 gap-2 text-xs text-builder-muted">
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    Daily calorie totals
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    Protein (g)
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    Carbs (g)
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    Fat (g)
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    Food / meal entries
                </li>
                <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    Dates &amp; timestamps
                </li>
            </ul>
        </div>
    </MigrateInstructionPage>
);

export default MigrateMacroFactorPage;
