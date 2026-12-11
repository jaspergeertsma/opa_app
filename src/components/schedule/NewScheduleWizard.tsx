
import { useState, useEffect, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { Volunteer } from '../../types'
import { generateSchedule } from '../../lib/scheduler'
import { ArrowRight, ArrowLeft, Calendar as CalendarIcon, Users, Wand2, Check, Plus, Trash2 } from 'lucide-react'
import { Card, CardContent } from '../ui/Card'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { Badge } from '../ui/Badge'
import clsx from 'clsx'

// Format a Date as YYYY-MM-DD in local time (avoids timezone shifts of toISOString)
const toDateString = (d: Date) => {
    const yyyy = d.getFullYear()
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    return `${yyyy}-${mm}-${dd}`
}

const parseDate = (s: string) => {
    const [y, m, d] = s.split('-').map(Number)
    return new Date(y, m - 1, d)
}

// First Saturday of every month that falls within [start, end] (inclusive)
const firstSaturdaysInRange = (start: string, end: string): string[] => {
    if (!start || !end || start > end) return []
    const result: string[] = []
    const startDate = parseDate(start)
    const cursor = new Date(startDate.getFullYear(), startDate.getMonth(), 1)
    const endDate = parseDate(end)

    while (cursor <= endDate) {
        const d = new Date(cursor)
        d.setDate(d.getDate() + (6 - d.getDay() + 7) % 7) // move to first Saturday
        const str = toDateString(d)
        if (str >= start && str <= end) result.push(str)
        cursor.setMonth(cursor.getMonth() + 1)
    }
    return result
}

const defaultName = (start: string, end: string) => {
    const startYear = start ? parseDate(start).getFullYear() : new Date().getFullYear() + 1
    const endYear = end ? parseDate(end).getFullYear() : startYear
    return startYear === endYear ? `Rooster ${startYear}` : `Rooster ${startYear}-${endYear}`
}

const formatDateLabel = (s: string) =>
    s ? parseDate(s).toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : 'Nieuwe datum'

export default function NewScheduleWizard() {
    const navigate = useNavigate()
    const [step, setStep] = useState(1)
    const [loading, setLoading] = useState(false)

    // Data State
    const nextYear = new Date().getFullYear() + 1
    const [startDate, setStartDate] = useState(`${nextYear}-01-01`)
    const [endDate, setEndDate] = useState(`${nextYear}-12-31`)
    const [name, setName] = useState(defaultName(`${nextYear}-01-01`, `${nextYear}-12-31`))
    const [nameTouched, setNameTouched] = useState(false)
    const [allVolunteers, setAllVolunteers] = useState<Volunteer[]>([])
    const [selectedVolunteers, setSelectedVolunteers] = useState<Set<string>>(new Set())
    const [dates, setDates] = useState<string[]>([])

    useEffect(() => {
        // Load volunteers on mount
        supabase.from('volunteers').select('*').eq('active', true).then(({ data }: { data: any }) => {
            if (data) {
                setAllVolunteers(data as Volunteer[])
                setSelectedVolunteers(new Set((data as Volunteer[]).map(v => v.id)))
            }
        })

    }, [])

    // Regenerate default dates (first Saturday of each month) whenever the period changes
    useEffect(() => {
        setDates(firstSaturdaysInRange(startDate, endDate))
        if (!nameTouched) setName(defaultName(startDate, endDate))
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [startDate, endDate])

    const periodError = useMemo(() => {
        if (!startDate || !endDate) return 'Vul een begin- en einddatum in.'
        if (startDate > endDate) return 'De einddatum moet na de begindatum liggen.'
        return null
    }, [startDate, endDate])

    const validDates = useMemo(() => [...new Set(dates.filter(d => d))].sort(), [dates])

    const canProceed =
        (step === 1 && !periodError && name.trim() !== '') ||
        (step === 2 && selectedVolunteers.size > 0) ||
        (step === 3 && validDates.length > 0)

    const handleNext = () => setStep(s => s + 1)
    const handleBack = () => setStep(s => s - 1)

    const toggleVolunteer = (id: string) => {
        const newSet = new Set(selectedVolunteers)
        if (newSet.has(id)) newSet.delete(id)
        else newSet.add(id)
        setSelectedVolunteers(newSet)
    }

    const handleDateChange = (index: number, val: string) => {
        const newDates = [...dates]
        newDates[index] = val
        setDates(newDates)
    }

    const removeDate = (index: number) => setDates(dates.filter((_, i) => i !== index))
    const addDate = () => setDates([...dates, ''])

    // Generation Logic
    const generateAndSave = async () => {
        setLoading(true)

        try {
            // 1. Create Schedule
            const { data: scheduleData, error: sError } = await supabase
                .from('schedules')
                .insert({ name: name.trim(), year: parseDate(startDate).getFullYear(), is_active: false })
                .select()
                .single()

            if (sError || !scheduleData) throw sError

            const scheduleId = scheduleData.id

            // 2. Prepare Generation
            // Roles set for each date: V1, V2, L1, L2, R1, R2
            const pool = allVolunteers.filter(v => selectedVolunteers.has(v.id))

            // 3. Generate using Engine (2-Phase)
            const result = generateSchedule(validDates, pool)

            // 4. Insert Dates
            const tempIdMap = new Map<string, string>() // temp_id -> db_id
            const dateRows = []
            for (const d of result.schedule_dates) {
                const { data, error } = await supabase
                    .from('schedule_dates')
                    .insert({ schedule_id: scheduleId, date: d.date })
                    .select()
                    .single()

                if (error || !data) throw error
                tempIdMap.set(d.temp_id, data.id)
                dateRows.push(data)
            }

            // 5. Insert Assignments
            const assignmentsToInsert = result.assignments.map(a => ({
                schedule_date_id: tempIdMap.get(a.date_temp_id),
                role: a.role,
                volunteer_id: a.volunteer_id
            }))

            if (assignmentsToInsert.length > 0) {
                const { error: aError } = await supabase
                    .from('assignments')
                    .insert(assignmentsToInsert)

                if (aError) throw aError
            }

            // Success
            navigate(`/schedule/${scheduleId}`)

        } catch (err: any) {
            console.error(err)
            alert('Error generating schedule: ' + err.message)
        } finally {
            setLoading(false)
        }
    }

    return (
        <div className="max-w-2xl mx-auto space-y-8">
            <div className="text-center">
                <h1 className="text-3xl font-bold mb-6">Nieuw Rooster</h1>
                <div className="flex justify-center items-center gap-4">
                    {[1, 2, 3, 4].map(s => {
                        const isActive = step >= s;
                        const isCurrent = step === s;
                        return (
                            <div key={s} className="flex items-center gap-4">
                                <div className={clsx(
                                    "w-10 h-10 rounded-full flex items-center justify-center font-bold text-sm transition-all duration-300",
                                    isActive
                                        ? "bg-gradient-to-br from-purple-600 to-purple-800 text-white shadow-lg shadow-purple-900/20"
                                        : "bg-[var(--color-bg-surface)] text-[var(--color-text-muted)] border border-[var(--color-border)]"
                                )}>
                                    {isActive && !isCurrent ? <Check size={16} /> : s}
                                </div>
                                {s < 4 && (
                                    <div className={clsx(
                                        "h-1 w-12 rounded-full transition-colors duration-300",
                                        step > s ? "bg-purple-600" : "bg-[var(--color-border)]"
                                    )} />
                                )}
                            </div>
                        )
                    })}
                </div>
            </div>

            <Card className="border-[var(--color-border)] bg-[var(--color-bg-surface)]">
                <CardContent className="p-8">
                    {/* STEP 1: Details */}
                    {step === 1 && (
                        <div className="animate-fade-in space-y-6">
                            <div className="flex items-center gap-3 mb-6">
                                <div className="p-2 bg-purple-500/10 rounded-lg">
                                    <CalendarIcon className="text-purple-400" size={24} />
                                </div>
                                <div>
                                    <h2 className="text-xl font-bold">Basisgegevens</h2>
                                    <p className="text-sm text-[var(--color-text-secondary)]">Stel de naam en de periode in voor het nieuwe rooster.</p>
                                </div>
                            </div>

                            <Input
                                label="Naam"
                                value={name}
                                onChange={e => { setName(e.target.value); setNameTouched(true) }}
                                placeholder="Bijv. Rooster 2026"
                                autoFocus
                            />

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <Input
                                    label="Begindatum"
                                    type="date"
                                    value={startDate}
                                    onChange={e => setStartDate(e.target.value)}
                                />
                                <Input
                                    label="Einddatum"
                                    type="date"
                                    value={endDate}
                                    min={startDate || undefined}
                                    onChange={e => setEndDate(e.target.value)}
                                />
                            </div>

                            {periodError ? (
                                <p className="text-sm text-red-400">{periodError}</p>
                            ) : (
                                <p className="text-sm text-[var(--color-text-muted)]">
                                    Er worden standaard {firstSaturdaysInRange(startDate, endDate).length} inzameldagen voorgesteld (1e zaterdag van elke maand in deze periode). Die kun je in stap 3 nog aanpassen.
                                </p>
                            )}
                        </div>
                    )}

                    {/* STEP 2: Volunteers */}
                    {step === 2 && (
                        <div className="animate-fade-in space-y-6">
                            <div className="flex items-center justify-between mb-6">
                                <div className="flex items-center gap-3">
                                    <div className="p-2 bg-purple-500/10 rounded-lg">
                                        <Users className="text-purple-400" size={24} />
                                    </div>
                                    <div>
                                        <h2 className="text-xl font-bold">Selecteer Vrijwilligers</h2>
                                        <p className="text-sm text-[var(--color-text-secondary)]">Kies wie er beschikbaar is voor dit rooster.</p>
                                    </div>
                                </div>
                                <Badge variant="outline">{selectedVolunteers.size} geselecteerd</Badge>
                            </div>

                            <div className="max-h-96 overflow-y-auto border border-[var(--color-border)] rounded-xl p-2 bg-[var(--color-bg-app)] custom-scrollbar">
                                {allVolunteers.map(v => (
                                    <label key={v.id} className="flex items-center justify-between p-3 hover:bg-[var(--color-bg-surface)] rounded-lg cursor-pointer transition-colors group">
                                        <span className="flex items-center gap-3">
                                            <div className={clsx(
                                                "w-5 h-5 rounded border flex items-center justify-center transition-colors",
                                                selectedVolunteers.has(v.id)
                                                    ? "bg-purple-600 border-purple-600 text-white"
                                                    : "border-[var(--color-text-muted)] group-hover:border-purple-400"
                                            )}>
                                                {selectedVolunteers.has(v.id) && <Check size={12} />}
                                            </div>
                                            <span className={clsx("font-medium", selectedVolunteers.has(v.id) ? "text-[var(--color-text-primary)]" : "text-[var(--color-text-secondary)]")}>
                                                {v.name}
                                            </span>
                                            {/* Hidden checkbox for accessibility */}
                                            <input
                                                type="checkbox"
                                                className="hidden"
                                                checked={selectedVolunteers.has(v.id)}
                                                onChange={() => toggleVolunteer(v.id)}
                                            />
                                        </span>
                                        {v.allow_double && <Badge variant="warning" className="text-xs">Mag dubbel</Badge>}
                                    </label>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* STEP 3: Dates */}
                    {step === 3 && (
                        <div className="animate-fade-in space-y-6">
                            <div className="flex items-center gap-3 mb-6">
                                <div className="p-2 bg-purple-500/10 rounded-lg">
                                    <CalendarIcon className="text-purple-400" size={24} />
                                </div>
                                <div>
                                    <h2 className="text-xl font-bold">Inzameldata</h2>
                                    <p className="text-sm text-[var(--color-text-secondary)]">Controleer de data (standaard 1e zaterdag v/d maand).</p>
                                </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                {dates.map((date, i) => (
                                    <div key={i}>
                                        <label className="text-xs font-medium text-[var(--color-text-secondary)] mb-1.5 block ml-1 capitalize">
                                            {formatDateLabel(date)}
                                        </label>
                                        <div className="flex gap-2">
                                            <input
                                                type="date"
                                                className="w-full bg-[var(--color-bg-app)] text-[var(--color-text-primary)] border border-[var(--color-border)] rounded-xl px-4 py-2.5 outline-none focus:border-[var(--color-primary-end)] focus:ring-1 focus:ring-[var(--color-primary-end)] transition-all"
                                                value={date}
                                                onChange={e => handleDateChange(i, e.target.value)}
                                            />
                                            <button
                                                type="button"
                                                onClick={() => removeDate(i)}
                                                className="shrink-0 px-3 rounded-xl border border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-red-400 hover:border-red-400/50 transition-colors"
                                                title="Datum verwijderen"
                                                aria-label="Datum verwijderen"
                                            >
                                                <Trash2 size={16} />
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>

                            {dates.length === 0 && (
                                <p className="text-sm text-[var(--color-text-muted)] text-center">
                                    Geen data in deze periode. Voeg handmatig een datum toe.
                                </p>
                            )}

                            <Button variant="secondary" onClick={addDate} icon={<Plus size={16} />}>
                                Datum toevoegen
                            </Button>
                        </div>
                    )}

                    {/* STEP 4: Confirm */}
                    {step === 4 && (
                        <div className="animate-fade-in space-y-8 text-center py-8">
                            <div className="w-20 h-20 bg-gradient-to-br from-purple-600 to-purple-800 rounded-2xl flex items-center justify-center mx-auto shadow-xl shadow-purple-900/30">
                                <Wand2 size={40} className="text-white" />
                            </div>

                            <div>
                                <h2 className="text-2xl font-bold mb-2">Klaar om te genereren?</h2>
                                <p className="text-[var(--color-text-secondary)] max-w-md mx-auto leading-relaxed">
                                    We gaan nu een concept-rooster maken voor <strong className="text-white">{name}</strong> met <strong className="text-white">{selectedVolunteers.size}</strong> vrijwilligers over <strong className="text-white">{validDates.length}</strong> dagen, van <strong className="text-white">{parseDate(startDate).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' })}</strong> t/m <strong className="text-white">{parseDate(endDate).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' })}</strong>.
                                </p>
                            </div>

                            <div className="bg-yellow-500/10 border border-yellow-500/20 p-4 rounded-xl text-left text-sm text-yellow-200/80 flex gap-3 max-w-lg mx-auto">
                                <div className="shrink-0 mt-0.5">⚠️</div>
                                <div>
                                    <strong>Let op:</strong> Dit is een eerste opzet op basis van eerlijke verdeling. Je kunt hierna alles nog handmatig aanpassen in de editor.
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Navigation */}
                    <div className="flex justify-between mt-8 pt-6 border-t border-[var(--color-border)]">
                        <Button
                            variant="ghost"
                            onClick={handleBack}
                            disabled={step === 1}
                            className={step === 1 ? 'invisible' : ''}
                            icon={<ArrowLeft size={16} />}
                        >
                            Vorige
                        </Button>

                        {step < 4 ? (
                            <Button onClick={handleNext} variant="primary" disabled={!canProceed}>
                                Volgende <ArrowRight size={16} className="ml-2" />
                            </Button>
                        ) : (
                            <Button onClick={generateAndSave} loading={loading} disabled={validDates.length === 0} variant="primary" className="bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-500 hover:to-pink-500 border-none shadow-lg shadow-purple-900/40">
                                {loading ? 'Genereren...' : 'Genereer Rooster'} <Wand2 size={16} className="ml-2" />
                            </Button>
                        )}
                    </div>
                </CardContent>
            </Card>
        </div>
    )
}
