$script:KilnStagingActors = @(
    [pscustomobject]@{ id = 'developer'; name = 'Developer'; role = 'developer' }
    [pscustomobject]@{ id = 'approver'; name = 'Approver'; role = 'approver' }
    [pscustomobject]@{ id = 'operator'; name = 'Operator'; role = 'operator' }
)
$script:KilnStagingBricksPerRun = 3
$script:KilnStagingOpeningGrant = 1000
$script:KilnStagingPresets = @(
    [pscustomobject]@{
        id = 'healthy'
        name = 'Healthy release'
        description = 'The function identity can read the source vault and process events.'
        readVault = $true
        bricksPerRun = $script:KilnStagingBricksPerRun
    }
    [pscustomobject]@{
        id = 'regression'
        name = 'Permission regression'
        description = 'The function identity loses permission to read the source vault.'
        readVault = $false
        bricksPerRun = $script:KilnStagingBricksPerRun
    }
)
$script:KilnStagingActions = @{
    '/api/staging/preview' = @{ role = 'developer'; name = 'preview'; fields = @('presetId') }
    '/api/staging/approve' = @{ role = 'approver'; name = 'approve'; fields = @('planId') }
    '/api/staging/apply' = @{ role = 'approver'; name = 'apply'; fields = @('planId') }
    '/api/staging/run' = @{ role = 'operator'; name = 'run'; fields = @() }
    '/api/staging/rollback' = @{ role = 'operator'; name = 'rollback'; fields = @() }
    '/api/staging/reset' = @{ role = 'operator'; name = 'reset'; fields = @() }
    '/api/staging/incidents/acknowledge' = @{ role = 'operator'; name = 'acknowledge incident'; fields = @('incidentId') }
    '/api/staging/incidents/close' = @{ role = 'operator'; name = 'close incident'; fields = @('incidentId', 'note') }
}
$script:KilnStagingLimits = @{ plans = 100; deployments = 100; runs = 333; audit = 500 }
$script:KilnStagingIncidentLimit = 100
$script:KilnStagingEncoding = [System.Text.UTF8Encoding]::new($false, $true)

function New-KilnStagingResponse {
    param([string]$Status, [hashtable]$Data)

    return @{ status = $Status; data = $Data }
}

function Find-KilnStagingPreset {
    param($Id)

    return $script:KilnStagingPresets | Where-Object { $_.id -ceq $Id } | Select-Object -First 1
}

function New-KilnStagingRelease {
    param([int]$Revision, $Preset, [string]$At, [string]$ActorId, [string]$Reason, $PlanId, $RollbackOf, $RestoredFrom)

    $policy = if ($Preset.readVault) { 'Read vault objects' } else { 'No permissions' }
    return [pscustomobject]@{
        id = "release-$Revision"
        revision = $Revision
        presetId = $Preset.id
        name = $Preset.name
        resources = @(
            [pscustomobject]@{ serviceId = 'objects'; name = 'staging-events'; configuration = 'Object writes emit an event to staging-processor.' }
            [pscustomobject]@{ serviceId = 'functions'; name = 'staging-processor'; configuration = 'Receives vault events using staging-reader as its execution identity.' }
            [pscustomobject]@{ serviceId = 'identities'; name = 'staging-reader'; configuration = "Trusted service is Functions. Policy is $policy." }
        )
        appliedAt = $At
        appliedBy = $ActorId
        reason = $Reason
        planId = $PlanId
        rollbackOf = $RollbackOf
        restoredFrom = $RestoredFrom
    }
}

function New-KilnStagingDocument {
    $at = [DateTimeOffset]::UtcNow.ToString('o')
    $baseline = New-KilnStagingRelease 1 (Find-KilnStagingPreset 'healthy') $at 'system' 'baseline' $null $null $null
    return [pscustomobject]@{
        version = 2
        cycle = 1
        revision = 1
        sequence = 0
        plans = @()
        deployments = @($baseline)
        activeRelease = $baseline
        lastHealthyRelease = $baseline
        runs = @()
        incidents = @()
        alert = [pscustomobject]@{ status = 'clear'; message = 'No active incident.'; runId = $null; updatedAt = $at }
        wallet = [pscustomobject]@{
            balance = $script:KilnStagingOpeningGrant
            grant = $script:KilnStagingOpeningGrant
            spent = 0
            bricksPerRun = $script:KilnStagingBricksPerRun
            ledger = @()
        }
        audit = @()
    }
}

function New-KilnStagingId {
    param($Document, [string]$Prefix)

    $Document.sequence++
    return "$Prefix-$($Document.sequence)"
}

function Add-KilnStagingHistory {
    param($Document, [string]$Field, $Entry)

    $entries = @($Entry) + @($Document.$Field)
    $Document.$Field = @($entries | Select-Object -First $script:KilnStagingLimits[$Field])
}

function Add-KilnStagingAudit {
    param($Document, $Actor, [string]$At, [string]$Action, [string]$Outcome, [string]$Reason, $PlanId, $RunId, $IncidentId)

    $record = [pscustomobject]@{
        id = New-KilnStagingId $Document 'audit'
        at = $At
        actor = $Actor.id
        role = $Actor.role
        action = $Action
        outcome = $Outcome
        reason = $Reason
        cycle = $Document.cycle
        revision = $Document.revision
        planId = $PlanId
        runId = $RunId
        incidentId = $IncidentId
    }
    Add-KilnStagingHistory $Document 'audit' $record
}

function Save-KilnStagingDocument {
    param($Document)

    $path = $script:KilnStagingStatePath
    if (-not $path) { return }

    $directory = [System.IO.Path]::GetDirectoryName($path)
    $nonce = [Guid]::NewGuid().ToString('N')
    $temporaryPath = Join-Path $directory ".kiln-staging-$nonce.tmp"
    $backupPath = $temporaryPath + '.bak'
    try {
        $json = ConvertTo-Json -InputObject $Document -Depth 12 -Compress
        [System.IO.File]::WriteAllText($temporaryPath, $json, $script:KilnStagingEncoding)
        if ([System.IO.File]::Exists($path)) {
            [System.IO.File]::Replace($temporaryPath, $path, $backupPath)
        }
        else {
            [System.IO.File]::Move($temporaryPath, $path)
        }
    }
    finally {
        foreach ($file in @($temporaryPath, $backupPath)) {
            if ([System.IO.File]::Exists($file)) {
                try { [System.IO.File]::Delete($file) }
                catch { Write-Verbose 'A temporary staging state file could not be cleaned up.' }
            }
        }
    }
}

function Test-KilnStagingDocument {
    param($Document)

    if ($Document.version -notin @(1, 2) -or
        $Document.cycle -isnot [int] -or $Document.cycle -lt 1 -or
        $Document.revision -isnot [int] -or $Document.revision -lt 1 -or
        $Document.sequence -isnot [int] -or $Document.sequence -lt 0 -or
        $Document.activeRelease.revision -ne $Document.revision -or
        $Document.activeRelease.id -cne "release-$($Document.revision)" -or
        $Document.lastHealthyRelease.presetId -cne 'healthy' -or
        $Document.lastHealthyRelease.revision -lt 1 -or $Document.lastHealthyRelease.revision -gt $Document.revision -or
        -not (Find-KilnStagingPreset $Document.activeRelease.presetId) -or
        $Document.alert.status -cnotin @('clear', 'triggered') -or
        $Document.wallet.grant -ne $script:KilnStagingOpeningGrant -or
        $Document.wallet.bricksPerRun -ne $script:KilnStagingBricksPerRun -or
        $Document.wallet.balance -lt 0 -or $Document.wallet.spent -lt 0 -or
        ($Document.wallet.balance + $Document.wallet.spent) -ne $script:KilnStagingOpeningGrant -or
        $Document.wallet.ledger -isnot [array] -or $Document.wallet.ledger.Count -gt $script:KilnStagingLimits.runs) {
        return $false
    }
    foreach ($field in $script:KilnStagingLimits.Keys) {
        if ($Document.$field -isnot [array] -or $Document.$field.Count -gt $script:KilnStagingLimits[$field]) { return $false }
    }
    if ($Document.version -eq 2 -and -not (Test-KilnStagingIncidents $Document)) { return $false }
    return ($Document.deployments.Count -gt 0 -and
        $Document.deployments[0].id -ceq $Document.activeRelease.id -and
        $Document.wallet.ledger.Count -eq $Document.runs.Count -and
        $Document.wallet.spent -eq ($Document.runs.Count * $script:KilnStagingBricksPerRun))
}

function Test-KilnStagingIncidents {
    param($Document)

    if ($Document.incidents -isnot [array] -or $Document.incidents.Count -gt $script:KilnStagingIncidentLimit) { return $false }
    $seenIds = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $activeCount = 0
    foreach ($incident in $Document.incidents) {
        if ($incident.id -cnotmatch '^incident-[0-9]{1,12}$' -or -not $seenIds.Add($incident.id) -or
            $incident.status -cnotin @('open', 'acknowledged', 'recovered', 'closed', 'archived') -or
            $incident.cycle -isnot [int] -or $incident.cycle -lt 1 -or $incident.cycle -gt $Document.cycle -or
            ($incident.cycle -lt $Document.cycle -and $incident.status -cnotin @('closed', 'archived')) -or
            $incident.openedRevision -isnot [int] -or $incident.openedRevision -lt 1 -or
            $incident.lastFailedRevision -isnot [int] -or $incident.lastFailedRevision -lt $incident.openedRevision -or
            $incident.lastFailedRevision -gt $Document.revision -or $incident.failureCount -isnot [int] -or
            $incident.failureCount -lt 1 -or $incident.openedRunId -cnotmatch '^run-[0-9]{1,12}$' -or
            $incident.lastFailedRunId -cnotmatch '^run-[0-9]{1,12}$' -or -not $incident.openedAt -or -not $incident.lastFailedAt) {
            return $false
        }
        $acknowledged = [bool]$incident.acknowledgedAt
        $recovered = [bool]$incident.recoveredAt
        if ($acknowledged -ne ($incident.acknowledgedBy -ceq 'operator') -or
            ($recovered -and ($incident.recoveredRunId -cnotmatch '^run-[0-9]{1,12}$' -or
                $incident.recoveredRevision -isnot [int] -or $incident.recoveredRevision -le $incident.lastFailedRevision -or
                $incident.recoveredRevision -gt $Document.revision))) {
            return $false
        }
        switch -CaseSensitive ($incident.status) {
            'open' { if ($acknowledged -or $recovered) { return $false }; $activeCount++ }
            'acknowledged' { if (-not $acknowledged -or $recovered) { return $false }; $activeCount++ }
            'recovered' { if (-not $recovered) { return $false } }
            'closed' {
                if (-not ($acknowledged -and $recovered -and $incident.closedAt -and $incident.closedBy -ceq 'operator') -or
                    -not (Test-KilnStagingNote $incident.resolutionNote)) { return $false }
            }
            'archived' { if ($incident.cycle -eq $Document.cycle -or -not $incident.archivedAt) { return $false } }
        }
    }
    $expectedActiveCount = if ($Document.alert.status -ceq 'triggered') { 1 } else { 0 }
    return $activeCount -eq $expectedActiveCount
}

function Convert-KilnStagingIncidents {
    param($Document)

    $Document | Add-Member -NotePropertyName incidents -NotePropertyValue @()
    foreach ($record in $Document.audit) { $record | Add-Member -NotePropertyName incidentId -NotePropertyValue $null }
    for ($index = $Document.runs.Count - 1; $index -ge 0; $index--) {
        $run = $Document.runs[$index]
        $run | Add-Member -NotePropertyName incidentId -NotePropertyValue $null
        [void](Update-KilnStagingIncidentFromRun $Document $run)
    }
    $Document.version = 2
}

function Initialize-StagingCoordinator {
    param([AllowEmptyString()][string]$StatePath = '')

    $path = if ($StatePath) { [System.IO.Path]::GetFullPath($StatePath) } else { '' }
    $document = New-KilnStagingDocument
    $needsSave = $true
    if ($path) {
        [void][System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($path))
        if ([System.IO.File]::Exists($path)) {
            $file = [System.IO.FileInfo]::new($path)
            if ($file.Length -gt 2097152 -or ($file.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
                throw 'The staging state file is too large or uses an unsupported path.'
            }
            try {
                $text = [System.IO.File]::ReadAllText($path, $script:KilnStagingEncoding)
                $document = ConvertFrom-Json -InputObject $text -ErrorAction Stop
                if (-not (Test-KilnStagingDocument $document)) { throw 'Invalid staging state.' }
                $needsSave = $document.version -eq 1
                if ($needsSave) {
                    Convert-KilnStagingIncidents $document
                    if (-not (Test-KilnStagingDocument $document)) { throw 'Invalid migrated staging state.' }
                }
            }
            catch { throw 'The staging state could not be restored. The existing file was preserved.' }
        }
    }

    $script:KilnStagingStatePath = $path
    $script:KilnStagingDocument = $document
    $script:KilnStagingSessions = [System.Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
    if ($path -and $needsSave) { Save-KilnStagingDocument $document }
}

function Copy-KilnStagingDocument {
    $json = ConvertTo-Json -InputObject $script:KilnStagingDocument -Depth 12 -Compress
    return ConvertFrom-Json -InputObject $json -ErrorAction Stop
}

function Confirm-KilnStagingDocument {
    param($Document, $Response)

    try { Save-KilnStagingDocument $Document }
    catch {
        Write-Verbose 'The staging transaction could not be saved.'
        return New-KilnStagingResponse '500 Internal Server Error' @{ error = 'The staging change could not be saved.' }
    }
    $script:KilnStagingDocument = $Document
    return $Response
}

function Test-KilnStagingInput {
    param($Body, [string[]]$Fields)

    if ($Body -isnot [pscustomobject]) { return $false }
    $properties = @($Body.PSObject.Properties | ForEach-Object { $_.Name })
    if ($properties.Count -ne $Fields.Count) { return $false }
    foreach ($property in $properties) {
        if ($property -cnotin $Fields -or $Body.$property -isnot [string]) { return $false }
        switch -CaseSensitive ($property) {
            'note' { if (-not (Test-KilnStagingNote $Body.$property)) { return $false } }
            'incidentId' { if ($Body.$property -cnotmatch '^incident-[0-9]{1,12}$') { return $false } }
            default { if ($Body.$property -cnotmatch '^[a-z0-9-]{1,40}$') { return $false } }
        }
    }
    return $true
}

function Test-KilnStagingNote {
    param($Note)

    return ($Note -is [string] -and $Note.Length -le 240 -and $Note.Trim().Length -ge 3 -and
        $Note -cnotmatch '[\p{Cc}\u2028\u2029]')
}

function New-KilnStagingToken {
    $bytes = New-Object byte[] 32
    $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $generator.GetBytes($bytes) }
    finally { $generator.Dispose() }
    return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function Start-KilnStagingSession {
    param($Body, [DateTimeOffset]$Now)

    if (-not (Test-KilnStagingInput $Body @('actorId'))) {
        return New-KilnStagingResponse '400 Bad Request' @{ error = 'Choose a seeded training actor.' }
    }
    $actor = $script:KilnStagingActors | Where-Object { $_.id -ceq $Body.actorId } | Select-Object -First 1
    if (-not $actor) {
        return New-KilnStagingResponse '400 Bad Request' @{ error = 'Choose a seeded training actor.' }
    }
    foreach ($key in @($script:KilnStagingSessions.Keys)) {
        if ($Now -ge $script:KilnStagingSessions[$key].expiresAt) {
            [void]$script:KilnStagingSessions.Remove($key)
        }
    }
    if ($script:KilnStagingSessions.Count -ge 128) {
        $oldest = $script:KilnStagingSessions.GetEnumerator() | Sort-Object { $_.Value.expiresAt } | Select-Object -First 1
        [void]$script:KilnStagingSessions.Remove($oldest.Key)
    }
    $token = New-KilnStagingToken
    $script:KilnStagingSessions.Add($token, @{ actor = $actor; expiresAt = $Now.AddHours(8) })
    return New-KilnStagingResponse '200 OK' @{ token = $token; actor = $actor }
}

function Find-KilnStagingActor {
    param([string]$Token, [DateTimeOffset]$Now)

    if ($Token -cmatch '^[A-Za-z0-9_-]{43}$' -and $script:KilnStagingSessions.ContainsKey($Token)) {
        $session = $script:KilnStagingSessions[$Token]
        if ($Now -lt $session.expiresAt) { return $session.actor }
        [void]$script:KilnStagingSessions.Remove($Token)
    }
}

function Get-KilnStagingObjectives {
    param($Document)

    $regressionPlans = @($Document.plans | Where-Object { $_.presetId -ceq 'regression' })
    $approval = @($regressionPlans | Where-Object { $_.approvedAt })
    $applied = @($Document.deployments | Where-Object { $_.presetId -ceq 'regression' -and $_.reason -ceq 'apply' })
    $failed = @($Document.runs | Where-Object { $_.outcome -ceq 'failed' -and $_.revision -in $applied.revision })
    $failedReleases = @($applied | Where-Object { $_.revision -in $failed.revision })
    $rollback = @($Document.deployments | Where-Object { $_.reason -ceq 'rollback' -and $_.rollbackOf -cin $failedReleases.id })
    $recovered = @($Document.runs | Where-Object { $_.outcome -ceq 'healthy' -and $_.revision -in $rollback.revision })
    $reconciled = $failed.Count -gt 0 -and $recovered.Count -gt 0 -and
        ($Document.wallet.spent -eq ($Document.runs.Count * $script:KilnStagingBricksPerRun)) -and
        ($Document.wallet.balance -eq ($Document.wallet.grant - $Document.wallet.spent))

    return @(
        @{ id = 'preview'; description = 'Preview the permission regression as Developer.'; complete = $regressionPlans.Count -gt 0 }
        @{ id = 'approve'; description = 'Approve the plan as Approver.'; complete = $approval.Count -gt 0 }
        @{ id = 'apply'; description = 'Deploy the approved regression to staging.'; complete = $applied.Count -gt 0 }
        @{ id = 'diagnose'; description = 'Send an event as Operator and inspect the permission failure.'; complete = $failed.Count -gt 0 }
        @{ id = 'rollback'; description = 'Restore the known-good configuration with a rollback.'; complete = $rollback.Count -gt 0 }
        @{ id = 'verify'; description = 'Send a second event to verify recovery.'; complete = $recovered.Count -gt 0 }
        @{ id = 'reconcile'; description = 'Record both event charges in the Bricks ledger.'; complete = $reconciled }
    )
}

function Get-KilnStagingOverview {
    param($Actor)

    $document = $script:KilnStagingDocument
    return New-KilnStagingResponse '200 OK' @{
        actor = $Actor
        project = @{ id = 'staging'; name = 'Staging'; region = 'cedar-reach'; regionName = 'Cedar Reach'; cycle = $document.cycle }
        activeRelease = $document.activeRelease
        presets = $script:KilnStagingPresets
        plans = @($document.plans)
        deployments = @($document.deployments)
        runs = @($document.runs)
        incidents = @($document.incidents)
        alert = $document.alert
        wallet = $document.wallet
        audit = @($document.audit)
        objectives = @(Get-KilnStagingObjectives $document)
    }
}

function Deny-KilnStagingAction {
    param($Document, $Actor, [string]$At, [string]$Action, [string]$Status, [string]$Reason, $PlanId, $IncidentId)

    Add-KilnStagingAudit $Document $Actor $At $Action 'denied' $Reason $PlanId $null $IncidentId
    return New-KilnStagingResponse $Status @{ error = $Reason }
}

function New-KilnStagingPlan {
    param($Document, $Actor, [string]$At, [string]$PresetId)

    $preset = Find-KilnStagingPreset $PresetId
    if (-not $preset) {
        return Deny-KilnStagingAction $Document $Actor $At 'preview' '400 Bad Request' 'Choose a listed release preset.' $null
    }
    if ($preset.id -ceq $Document.activeRelease.presetId) {
        return Deny-KilnStagingAction $Document $Actor $At 'preview' '409 Conflict' 'The active release already matches this preset.' $null
    }

    $previousPolicy = if ($preset.readVault) { 'No permissions' } else { 'Read vault objects' }
    $nextPolicy = if ($preset.readVault) { 'Read vault objects' } else { 'No permissions' }
    $plan = [pscustomobject]@{
        id = New-KilnStagingId $Document 'plan'
        presetId = $preset.id
        name = $preset.name
        baseRevision = $Document.revision
        status = 'previewed'
        createdAt = $At
        createdBy = $Actor.id
        approvedAt = $null
        approvedBy = $null
        appliedAt = $null
        appliedRevision = $null
        deploymentId = $null
        diff = @([pscustomobject]@{ serviceId = 'identities'; path = 'staging-reader.policy'; before = $previousPolicy; after = $nextPolicy })
        bricksPerRun = $script:KilnStagingBricksPerRun
    }
    Add-KilnStagingHistory $Document 'plans' $plan
    Add-KilnStagingAudit $Document $Actor $At 'preview' 'succeeded' "Previewed the $($preset.name) from revision $($Document.revision)." $plan.id $null
    return New-KilnStagingResponse '201 Created' @{ plan = $plan }
}

function Set-KilnStagingRelease {
    param($Document, $Release)

    $Document.revision = $Release.revision
    $Document.activeRelease = $Release
    Add-KilnStagingHistory $Document 'deployments' $Release
    foreach ($plan in $Document.plans) {
        if ($plan.status -cin @('previewed', 'approved') -and $plan.baseRevision -ne $Release.revision) {
            $plan.status = 'stale'
        }
    }
}

function Invoke-KilnStagingPlanAction {
    param($Document, $Actor, [string]$At, [string]$Action, [string]$PlanId)

    $plan = $Document.plans | Where-Object { $_.id -ceq $PlanId } | Select-Object -First 1
    if (-not $plan) {
        return Deny-KilnStagingAction $Document $Actor $At $Action '404 Not Found' 'This plan is unavailable in the current exercise.' $PlanId
    }
    if ($plan.status -ceq 'applied' -and $Action -ceq 'apply') {
        $deployment = $Document.deployments | Where-Object { $_.id -ceq $plan.deploymentId } | Select-Object -First 1
        if ($deployment) {
            Add-KilnStagingAudit $Document $Actor $At $Action 'unchanged' 'This plan was already deployed.' $plan.id $null
            return New-KilnStagingResponse '200 OK' @{ deployment = $deployment; plan = $plan }
        }
    }
    if ($plan.baseRevision -ne $Document.revision -or $plan.status -ceq 'stale') {
        return Deny-KilnStagingAction $Document $Actor $At $Action '409 Conflict' 'The staging revision changed. Preview a fresh plan before approval or deployment.' $plan.id
    }

    if ($Action -ceq 'approve') {
        if ($plan.status -ceq 'approved') {
            Add-KilnStagingAudit $Document $Actor $At $Action 'unchanged' 'This plan was already approved.' $plan.id $null
            return New-KilnStagingResponse '200 OK' @{ plan = $plan }
        }
        if ($plan.status -cne 'previewed' -or $plan.createdBy -ceq $Actor.id) {
            return Deny-KilnStagingAction $Document $Actor $At $Action '409 Conflict' 'A separate approver must review a previewed plan.' $plan.id
        }
        $plan.status = 'approved'
        $plan.approvedAt = $At
        $plan.approvedBy = $Actor.id
        Add-KilnStagingAudit $Document $Actor $At $Action 'succeeded' 'Approved the staged change.' $plan.id $null
        return New-KilnStagingResponse '200 OK' @{ plan = $plan }
    }

    if ($plan.status -cne 'approved' -or -not $plan.approvedBy) {
        return Deny-KilnStagingAction $Document $Actor $At $Action '409 Conflict' 'Approve the preview before deploying it.' $plan.id
    }
    $preset = Find-KilnStagingPreset $plan.presetId
    if (-not $preset) {
        return Deny-KilnStagingAction $Document $Actor $At $Action '409 Conflict' 'The plan preset is unavailable. Preview a fresh plan.' $plan.id
    }
    $release = New-KilnStagingRelease ($Document.revision + 1) $preset $At $Actor.id 'apply' $plan.id $null $null
    $plan.status = 'applied'
    $plan.appliedAt = $At
    $plan.appliedRevision = $release.revision
    $plan.deploymentId = $release.id
    Set-KilnStagingRelease $Document $release
    Add-KilnStagingAudit $Document $Actor $At $Action 'succeeded' 'Deployed the approved staging plan.' $plan.id $null
    return New-KilnStagingResponse '201 Created' @{ deployment = $release; plan = $plan }
}

function Update-KilnStagingIncidentFromRun {
    param($Document, $Run)

    $incident = $Document.incidents | Where-Object { $_.status -cin @('open', 'acknowledged') } | Select-Object -First 1
    if ($Run.outcome -ceq 'healthy') {
        if ($incident) {
            $Run.incidentId = $incident.id
            $incident.status = 'recovered'
            $incident.recoveredAt = $Run.at
            $incident.recoveredRevision = $Run.revision
            $incident.recoveredRunId = $Run.id
        }
        return $incident
    }

    if (-not $incident) {
        $incident = [pscustomobject]@{
            id = New-KilnStagingId $Document 'incident'
            title = 'Vault event processing interrupted'
            impact = 'The Object Vault accepts writes, but the Function cannot process their events.'
            status = 'open'
            cycle = $Document.cycle
            openedAt = $Run.at
            openedRevision = $Run.revision
            openedRunId = $Run.id
            lastFailedAt = $null
            lastFailedRevision = $null
            lastFailedRunId = $null
            failureCount = 0
            acknowledgedAt = $null
            acknowledgedBy = $null
            recoveredAt = $null
            recoveredRevision = $null
            recoveredRunId = $null
            closedAt = $null
            closedBy = $null
            resolutionNote = $null
            archivedAt = $null
        }
        $Document.incidents = @((@($incident) + @($Document.incidents)) | Select-Object -First $script:KilnStagingIncidentLimit)
    }
    $incident.lastFailedAt = $Run.at
    $incident.lastFailedRevision = $Run.revision
    $incident.lastFailedRunId = $Run.id
    $incident.failureCount++
    $Run.incidentId = $incident.id
    return $incident
}

function Invoke-KilnStagingIncidentAction {
    param($Document, $Actor, [string]$At, [string]$Action, [string]$IncidentId, [string]$Note)

    $incident = $Document.incidents | Where-Object { $_.id -ceq $IncidentId } | Select-Object -First 1
    if (-not $incident) {
        return Deny-KilnStagingAction $Document $Actor $At $Action '404 Not Found' 'This staging incident is unavailable.' $null $IncidentId
    }
    if ($incident.status -ceq 'archived') {
        return Deny-KilnStagingAction $Document $Actor $At $Action '409 Conflict' 'This incident was archived when the exercise restarted.' $null $IncidentId
    }

    $outcome = 'succeeded'
    if ($Action -ceq 'acknowledge incident') {
        if ($incident.acknowledgedAt) {
            $outcome = 'unchanged'
            $reason = 'This incident was already acknowledged.'
        }
        else {
            $incident.acknowledgedAt = $At
            $incident.acknowledgedBy = $Actor.id
            if ($incident.status -ceq 'open') { $incident.status = 'acknowledged' }
            $reason = 'Acknowledged the staging incident.'
        }
        $runId = $incident.lastFailedRunId
    }
    else {
        $Note = $Note.Trim()
        if ($incident.status -ceq 'closed') {
            if ($incident.resolutionNote -cne $Note) {
                return Deny-KilnStagingAction $Document $Actor $At $Action '409 Conflict' 'This incident already has a recorded resolution.' $null $IncidentId
            }
            $outcome = 'unchanged'
            $reason = 'This incident was already closed.'
        }
        else {
            if (-not ($incident.acknowledgedAt -and $incident.recoveredRunId)) {
                return Deny-KilnStagingAction $Document $Actor $At $Action '409 Conflict' 'Acknowledge this incident and verify recovery before closing it.' $null $IncidentId
            }
            $incident.status = 'closed'
            $incident.closedAt = $At
            $incident.closedBy = $Actor.id
            $incident.resolutionNote = $Note
            $reason = 'Closed the staging incident with a resolution note.'
        }
        $runId = $incident.recoveredRunId
    }
    Add-KilnStagingAudit $Document $Actor $At $Action $outcome $reason $null $runId $IncidentId
    return New-KilnStagingResponse '200 OK' @{ incident = $incident }
}

function Invoke-KilnStagingEvent {
    param($Document, $Actor, [string]$At)

    $wallet = $Document.wallet
    $charge = $script:KilnStagingBricksPerRun
    if ($wallet.balance -lt $charge) {
        return Deny-KilnStagingAction $Document $Actor $At 'run' '409 Conflict' 'The staging wallet cannot cover this event. Reset the lab to restore practice Bricks.' $null
    }
    $preset = Find-KilnStagingPreset $Document.activeRelease.presetId
    $passed = $preset.readVault
    $permissionCheck = if ($passed) {
        [pscustomobject]@{ serviceId = 'identities'; status = 'passed'; message = 'staging-reader can read the source vault.' }
    }
    else {
        [pscustomobject]@{ serviceId = 'identities'; status = 'failed'; message = 'staging-reader was denied access to the source vault. Its permission preset does not allow vault reads.' }
    }
    $processingCheck = if ($passed) {
        [pscustomobject]@{ serviceId = 'functions'; status = 'passed'; message = 'staging-processor read the stored object and completed the event.' }
    }
    else {
        [pscustomobject]@{ serviceId = 'functions'; status = 'skipped'; message = 'staging-processor could not read the object. Processing stopped.' }
    }

    $wallet.balance -= $charge
    $wallet.spent += $charge
    $run = [pscustomobject]@{
        id = New-KilnStagingId $Document 'run'
        at = $At
        actor = $Actor.id
        revision = $Document.revision
        outcome = if ($passed) { 'healthy' } else { 'failed' }
        incidentId = $null
        checks = @(
            [pscustomobject]@{ serviceId = 'objects'; status = 'passed'; message = 'staging-events accepted the test object and emitted an event.' }
            $permissionCheck
            $processingCheck
        )
        bricksCharged = $charge
        balanceAfter = $wallet.balance
    }
    $entry = [pscustomobject]@{
        id = New-KilnStagingId $Document 'ledger'
        at = $At
        actor = $Actor.id
        runId = $run.id
        delta = -$charge
        balanceAfter = $wallet.balance
        reason = 'Test event covered one vault write and one function invocation.'
    }
    $wallet.ledger = @($entry) + @($wallet.ledger)
    Add-KilnStagingHistory $Document 'runs' $run
    $incident = Update-KilnStagingIncidentFromRun $Document $run
    $Document.alert = [pscustomobject]@{
        status = if ($passed) { 'clear' } else { 'triggered' }
        message = if ($passed) { 'The latest staging event completed.' } else { 'The staging processor cannot read the source vault.' }
        runId = $run.id
        updatedAt = $At
    }
    if ($passed) { $Document.lastHealthyRelease = $Document.activeRelease }
    $auditOutcome = if ($passed) { 'succeeded' } else { 'failed' }
    Add-KilnStagingAudit $Document $Actor $At 'run' $auditOutcome $Document.alert.message $Document.activeRelease.planId $run.id $run.incidentId
    if ($incident -and $passed) {
        Add-KilnStagingAudit $Document $Actor $At 'incident-recover' 'succeeded' 'A healthy event verified recovery for this incident.' $Document.activeRelease.planId $run.id $incident.id
    }
    elseif ($incident -and $incident.failureCount -eq 1) {
        Add-KilnStagingAudit $Document $Actor $At 'incident-open' 'succeeded' 'The failed event opened a staging incident.' $Document.activeRelease.planId $run.id $incident.id
    }
    return New-KilnStagingResponse '201 Created' @{ run = $run; incident = $incident }
}

function Restore-KilnStagingRelease {
    param($Document, $Actor, [string]$At)

    $previous = $Document.activeRelease
    $knownGood = $Document.lastHealthyRelease
    if ($previous.presetId -ceq 'healthy' -or -not $knownGood) {
        return Deny-KilnStagingAction $Document $Actor $At 'rollback' '409 Conflict' 'Rollback becomes available after a regression release is deployed.' $previous.planId
    }
    $release = New-KilnStagingRelease ($Document.revision + 1) (Find-KilnStagingPreset $knownGood.presetId) $At $Actor.id 'rollback' $null $previous.id $knownGood.id
    Set-KilnStagingRelease $Document $release
    Add-KilnStagingAudit $Document $Actor $At 'rollback' 'succeeded' "Restored configuration from revision $($knownGood.revision). Send a test event to verify recovery." $previous.planId $null
    return New-KilnStagingResponse '201 Created' @{ deployment = $release }
}

function Reset-KilnStagingLab {
    param($Document, $Actor, [string]$At)

    foreach ($incident in $Document.incidents) {
        if ($incident.status -cnotin @('closed', 'archived')) {
            $incident.status = 'archived'
            $incident.archivedAt = $At
            Add-KilnStagingAudit $Document $Actor $At 'incident-archive' 'succeeded' 'Archived this incident during the exercise reset.' $null $incident.lastFailedRunId $incident.id
        }
    }
    $Document.cycle++
    $baseline = New-KilnStagingRelease ($Document.revision + 1) (Find-KilnStagingPreset 'healthy') $At $Actor.id 'baseline' $null $null $null
    $Document.revision = $baseline.revision
    $Document.activeRelease = $baseline
    $Document.lastHealthyRelease = $baseline
    $Document.deployments = @($baseline)
    $Document.plans = @()
    $Document.runs = @()
    $Document.alert = [pscustomobject]@{ status = 'clear'; message = 'No active incident.'; runId = $null; updatedAt = $At }
    $Document.wallet.balance = $script:KilnStagingOpeningGrant
    $Document.wallet.spent = 0
    $Document.wallet.ledger = @()
    Add-KilnStagingAudit $Document $Actor $At 'reset' 'succeeded' 'Started a fresh staging exercise with a healthy baseline and practice Bricks.' $null $null
    return New-KilnStagingResponse '200 OK' @{ reset = $true; deployment = $baseline }
}

function Invoke-StagingCoordinator {
    param([string]$Method, [string]$Path, $Body, [string]$Token)

    $readPaths = @('/api/staging/actors', '/api/staging/overview')
    $postPaths = @('/api/staging/session') + @($script:KilnStagingActions.Keys)
    if ($Path -cin $readPaths) { $expectedMethod = 'GET' }
    elseif ($Path -cin $postPaths) { $expectedMethod = 'POST' }
    else { return New-KilnStagingResponse '404 Not Found' @{ error = 'Staging endpoint not found.' } }

    if ($Method -cne $expectedMethod) {
        $response = New-KilnStagingResponse '405 Method Not Allowed' @{ error = "Use $expectedMethod for this staging endpoint." }
        $response.allow = $expectedMethod
        return $response
    }

    $now = [DateTimeOffset]::UtcNow
    if ($Path -ceq '/api/staging/actors') { return New-KilnStagingResponse '200 OK' @{ actors = $script:KilnStagingActors } }
    if ($Path -ceq '/api/staging/session') { return Start-KilnStagingSession $Body $now }
    $actor = Find-KilnStagingActor $Token $now
    if (-not $actor) {
        return New-KilnStagingResponse '401 Unauthorized' @{ error = 'Select a training role to start a staging session.' }
    }
    if ($Path -ceq '/api/staging/overview') { return Get-KilnStagingOverview $actor }

    $rule = $script:KilnStagingActions[$Path]
    $at = $now.ToString('o')
    $document = Copy-KilnStagingDocument
    $incidentId = if ($rule.fields -ccontains 'incidentId' -and $Body -is [pscustomobject] -and
        $Body.incidentId -is [string] -and $Body.incidentId -cmatch '^incident-[0-9]{1,12}$') {
        $Body.incidentId
    }
    if ($actor.role -cne $rule.role) {
        $requiredActor = $script:KilnStagingActors | Where-Object { $_.role -ceq $rule.role } | Select-Object -First 1
        $reason = "$($actor.name) cannot $($rule.name) in staging. This action requires $($requiredActor.name)."
        $planId = if ($rule.fields -ccontains 'planId' -and $Body -is [pscustomobject] -and
            $Body.PSObject.Properties['planId'] -and $Body.planId -is [string] -and $Body.planId -cmatch '^plan-[0-9]{1,12}$') {
            $Body.planId
        }
        $response = Deny-KilnStagingAction $document $actor $at $rule.name '403 Forbidden' $reason $planId $incidentId
    }
    elseif (-not (Test-KilnStagingInput $Body $rule.fields)) {
        $reason = if ($rule.name -ceq 'close incident') { 'Provide an incident ID and a single-line resolution note 3 to 240 characters long.' }
        else { 'Use the expected fields for this staging action.' }
        $response = Deny-KilnStagingAction $document $actor $at $rule.name '400 Bad Request' $reason $null $incidentId
    }
    else {
        $response = switch -CaseSensitive ($rule.name) {
            'preview' { New-KilnStagingPlan $document $actor $at $Body.presetId }
            'approve' { Invoke-KilnStagingPlanAction $document $actor $at $rule.name $Body.planId }
            'apply' { Invoke-KilnStagingPlanAction $document $actor $at $rule.name $Body.planId }
            'run' { Invoke-KilnStagingEvent $document $actor $at }
            'rollback' { Restore-KilnStagingRelease $document $actor $at }
            'reset' { Reset-KilnStagingLab $document $actor $at }
            'acknowledge incident' { Invoke-KilnStagingIncidentAction $document $actor $at $rule.name $Body.incidentId }
            'close incident' { Invoke-KilnStagingIncidentAction $document $actor $at $rule.name $Body.incidentId $Body.note }
        }
    }
    return Confirm-KilnStagingDocument $document $response
}
