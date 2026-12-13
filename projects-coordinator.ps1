$script:KilnProjectApi = '/api/projects/v1/'
$script:KilnProjectGrant = 1000
$script:KilnProjectPageSize = 20
$script:KilnProjectAuditLimit = 250
$script:KilnProjectReplayLimit = 4096
$script:KilnProjectVaultLimit = 32
$script:KilnProjectObjectLimit = 64
$script:KilnProjectBodyLimit = 1024
$script:KilnProjectStateLimit = 24MB
$script:KilnProjectUtf8 = [System.Text.UTF8Encoding]::new($false, $true)
$script:KilnProjectRegions = @(
    [pscustomobject]@{ id = 'cedar-reach'; name = 'Cedar Reach' }
    [pscustomobject]@{ id = 'ember-basin'; name = 'Ember Basin' }
    [pscustomobject]@{ id = 'mist-harbor'; name = 'Mist Harbor' }
    [pscustomobject]@{ id = 'opal-ridge'; name = 'Opal Ridge' }
    [pscustomobject]@{ id = 'lumen-delta'; name = 'Lumen Delta' }
    [pscustomobject]@{ id = 'saffron-coast'; name = 'Saffron Coast' }
    [pscustomobject]@{ id = 'silver-steppe'; name = 'Silver Steppe' }
    [pscustomobject]@{ id = 'aurora-fjord'; name = 'Aurora Fjord' }
)
$script:KilnProjectActors = @(
    [pscustomobject]@{ id = 'developer'; name = 'Developer'; role = 'developer' }
    [pscustomobject]@{ id = 'approver'; name = 'Approver'; role = 'approver' }
    [pscustomobject]@{ id = 'operator'; name = 'Operator'; role = 'operator' }
)
$script:KilnProjectDirectory = @(
    [pscustomobject]@{ id = 'sandbox'; name = 'Sandbox' }
    [pscustomobject]@{ id = 'staging'; name = 'Staging' }
)
$script:KilnProjectAccessRules = @{
    developer = @{ sandbox = 'write' }
    approver = @{ staging = 'read' }
    operator = @{ sandbox = 'write'; staging = 'write' }
}
$script:KilnProjectOperations = @{
    'overview' = @{ fields = @(); optional = @('cursor'); write = $false }
    'vault/get' = @{ fields = @('vaultId'); optional = @('cursor'); write = $false }
    'vault/create' = @{ fields = @('name', 'requestKey'); optional = @(); write = $true }
    'vault/update' = @{ fields = @('vaultId', 'expectedVersion', 'labels', 'requestKey'); optional = @(); write = $true }
    'vault/delete' = @{ fields = @('vaultId', 'expectedVersion', 'requestKey'); optional = @(); write = $true }
    'object/put' = @{ fields = @('vaultId', 'key', 'content', 'requestKey'); optional = @('expectedVersion'); write = $true }
    'object/get' = @{ fields = @('vaultId', 'key'); optional = @(); write = $false }
    'object/delete' = @{ fields = @('vaultId', 'key', 'requestKey'); optional = @('expectedVersion'); write = $true }
    'import/preview' = @{ fields = @('vaults'); optional = @(); write = $false; writeAccess = $true }
    'import/apply' = @{ fields = @('vaults', 'planToken', 'requestKey'); optional = @(); write = $true }
}

function New-KilnProjectResponse {
    param([string]$Status, [hashtable]$Data)

    return @{ status = $Status; data = $Data }
}

function New-KilnProjectError {
    param([string]$Status, [string]$Code, [string]$Message, [string]$RequestId)

    return New-KilnProjectResponse $Status @{ error = $Message; code = $Code; requestId = $RequestId }
}

function New-KilnProjectState {
    return [pscustomobject]@{
        version = 1
        sequence = [long]0
        projects = @($script:KilnProjectDirectory | ForEach-Object {
            [pscustomobject]@{ id = $_.id; ledger = @(); vaults = @(); audit = @(); replays = @(); imports = @() }
        })
    }
}

function Save-KilnProjectState {
    param($State)

    if (-not $script:KilnProjectStatePath) { return }
    $path = $script:KilnProjectStatePath
    $temporaryPath = Join-Path ([IO.Path]::GetDirectoryName($path)) ('.kiln-projects-' + [Guid]::NewGuid().ToString('N') + '.tmp')
    $backupPath = $temporaryPath + '.bak'
    try {
        $text = ConvertTo-Json -InputObject $State -Depth 16 -Compress -ErrorAction Stop
        $bytes = $script:KilnProjectUtf8.GetBytes($text)
        if ($bytes.Length -gt $script:KilnProjectStateLimit) { throw 'The project state reached its storage limit.' }
        $file = [IO.FileStream]::new($temporaryPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        try {
            $file.Write($bytes, 0, $bytes.Length)
            $file.Flush($true)
        }
        finally { $file.Dispose() }
        if ([IO.File]::Exists($path)) { [IO.File]::Replace($temporaryPath, $path, $backupPath) }
        else { [IO.File]::Move($temporaryPath, $path) }
    }
    finally {
        foreach ($filePath in @($temporaryPath, $backupPath)) {
            if ([IO.File]::Exists($filePath)) {
                try { [IO.File]::Delete($filePath) }
                catch { Write-Verbose 'Could not remove a temporary project state file.' }
            }
        }
    }
}

function Test-KilnProjectNumber {
    param($Value, [long]$Minimum = 0, [long]$Maximum = [long]::MaxValue)

    return (($Value -is [int] -or $Value -is [long]) -and $Value -ge $Minimum -and $Value -le $Maximum)
}

function Test-KilnProjectDocument {
    param($State)

    if ($State -isnot [pscustomobject] -or $State.version -ne 1 -or
        -not (Test-KilnProjectNumber $State.sequence) -or $State.projects -isnot [array] -or
        $State.projects.Count -ne $script:KilnProjectDirectory.Count) { return $false }
    foreach ($definition in $script:KilnProjectDirectory) {
        $matchesProject = @($State.projects | Where-Object { $_.id -ceq $definition.id })
        if ($matchesProject.Count -ne 1) { return $false }
        $project = $matchesProject[0]
        if ($project.ledger -isnot [array] -or $project.ledger.Count -gt $script:KilnProjectGrant -or
            $project.vaults -isnot [array] -or $project.vaults.Count -gt $script:KilnProjectVaultLimit -or
            $project.audit -isnot [array] -or $project.audit.Count -gt $script:KilnProjectAuditLimit -or
            $project.replays -isnot [array] -or $project.replays.Count -gt $script:KilnProjectReplayLimit -or
            ($null -ne $project.PSObject.Properties['imports'] -and
                ($project.imports -isnot [array] -or $project.imports.Count -gt $State.sequence))) { return $false }
        $balance = $script:KilnProjectGrant
        $chargeIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($entry in $project.ledger) {
            $balance--
            if ($entry.delta -ne -1 -or $entry.balanceAfter -ne $balance -or
                $entry.requestId -cnotmatch '\Arequest-[0-9a-f]{32}\z' -or -not $chargeIds.Add($entry.requestId)) { return $false }
        }
        $ids = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        $vaultNames = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($vault in $project.vaults) {
            if (-not (Test-KilnProjectNumber $vault.order 1 $State.sequence) -or $vault.id -cne ('vault-' + $vault.order) -or
                -not $ids.Add($vault.id) -or $vault.projectId -cne $project.id -or
                $vault.region -cnotin $script:KilnProjectRegions.id -or $vault.name -cnotmatch '\A[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\z' -or
                -not $vaultNames.Add($vault.region + '/' + $vault.name) -or
                -not (Test-KilnProjectNumber $vault.version 1) -or $vault.objects -isnot [array] -or
                $vault.objects.Count -gt $script:KilnProjectObjectLimit -or $vault.labels -isnot [pscustomobject]) { return $false }
            $keys = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
            foreach ($object in $vault.objects) {
                if ($object.key -isnot [string] -or -not $keys.Add($object.key) -or
                    -not (Test-KilnProjectNumber $object.order 1 $vault.version) -or
                    -not (Test-KilnProjectNumber $object.version $object.order $vault.version) -or
                    -not (Test-KilnProjectNumber $object.size) -or
                    ($object.metadataOnly -ne $true -and ($object.content -isnot [string] -or
                        $object.size -ne $script:KilnProjectUtf8.GetByteCount($object.content) -or $object.size -gt $script:KilnProjectBodyLimit))) { return $false }
            }
        }
    }
    return $true
}

function Initialize-ProjectsCoordinator {
    param([AllowEmptyString()][string]$StatePath = '')

    $path = if ($StatePath) { [IO.Path]::GetFullPath($StatePath) } else { '' }
    $state = New-KilnProjectState
    if ($path) {
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
        if ([IO.File]::Exists($path)) {
            try {
                $file = [IO.FileInfo]::new($path)
                if ($file.Length -gt $script:KilnProjectStateLimit -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                    throw 'Unsupported project state file.'
                }
                $state = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($path, $script:KilnProjectUtf8)) -ErrorAction Stop
                if (-not (Test-KilnProjectDocument $state)) { throw 'Invalid project state.' }
                foreach ($project in $state.projects) {
                    if ($null -eq $project.PSObject.Properties['imports']) { $project | Add-Member -NotePropertyName imports -NotePropertyValue @() }
                }
            }
            catch { throw 'The shared project state could not be restored. The existing file was preserved.' }
        }
    }
    $script:KilnProjectState = $state
    $script:KilnProjectStatePath = $path
    $script:KilnProjectSessions = [Collections.Generic.Dictionary[string, object]]::new([StringComparer]::Ordinal)
    if ($path -and -not [IO.File]::Exists($path)) { Save-KilnProjectState $state }
}

function Copy-KilnProjectState {
    $text = ConvertTo-Json -InputObject $script:KilnProjectState -Depth 16 -Compress -ErrorAction Stop
    return ConvertFrom-Json -InputObject $text -ErrorAction Stop
}

function Complete-KilnProjectTransaction {
    param($State, $Response, [string]$RequestId)

    try { Save-KilnProjectState $State }
    catch {
        Write-Verbose 'The project transaction could not be saved.'
        return New-KilnProjectError '500 Internal Server Error' 'state_unavailable' 'The project change could not be saved. Retry with the same request key.' $RequestId
    }
    $script:KilnProjectState = $State
    return $Response
}

function Find-KilnProjectData {
    param($State, [string]$ProjectId)

    return $State.projects | Where-Object { $_.id -ceq $ProjectId } | Select-Object -First 1
}

function Get-KilnProjectScope {
    param([string]$ProjectId, $Actor)

    $entry = $script:KilnProjectDirectory | Where-Object { $_.id -ceq $ProjectId } | Select-Object -First 1
    if ($entry) {
        return [pscustomobject]@{ id = $entry.id; name = $entry.name; access = $script:KilnProjectAccessRules[$Actor.role][$entry.id] }
    }
}

function Test-KilnProjectFields {
    param($Body, [string[]]$Required, [string[]]$Optional = @())

    if ($Body -isnot [pscustomobject]) { return $false }
    $properties = @($Body.PSObject.Properties | ForEach-Object Name)
    foreach ($name in $Required) {
        if ($name -cnotin $properties) { return $false }
    }
    foreach ($name in $properties) {
        if ($name -cnotin $Required -and $name -cnotin $Optional) { return $false }
    }
    return $true
}

function Start-KilnProjectSession {
    param($Body, [string]$RequestId)

    if (-not (Test-KilnProjectFields $Body @('actorId')) -or $Body.actorId -isnot [string]) {
        return New-KilnProjectError '400 Bad Request' 'invalid_request' 'Choose a listed training actor.' $RequestId
    }
    $actor = $script:KilnProjectActors | Where-Object { $_.id -ceq $Body.actorId } | Select-Object -First 1
    if (-not $actor) { return New-KilnProjectError '400 Bad Request' 'invalid_request' 'Choose a listed training actor.' $RequestId }

    $now = [DateTimeOffset]::UtcNow
    foreach ($key in @($script:KilnProjectSessions.Keys)) {
        if ($now -ge $script:KilnProjectSessions[$key].expiresAt) { [void]$script:KilnProjectSessions.Remove($key) }
    }
    if ($script:KilnProjectSessions.Count -ge 512) {
        $oldest = $script:KilnProjectSessions.GetEnumerator() | Sort-Object { $_.Value.expiresAt } | Select-Object -First 1
        [void]$script:KilnProjectSessions.Remove($oldest.Key)
    }
    $bytes = [byte[]]::new(32)
    $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $generator.GetBytes($bytes) }
    finally { $generator.Dispose() }
    $token = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
    $session = @{ id = ('session-' + [Guid]::NewGuid().ToString('N')); actor = $actor; expiresAt = $now.AddHours(8) }
    $script:KilnProjectSessions.Add($token, $session)
    $projects = @($script:KilnProjectDirectory | ForEach-Object {
        $scope = Get-KilnProjectScope $_.id $actor
        if ($scope.access) { $scope }
    })
    return New-KilnProjectResponse '200 OK' @{
        token = $token
        actor = $actor
        projects = $projects
        expiresAt = $session.expiresAt.ToString('o')
        sessionId = $session.id
        requestId = $RequestId
    }
}

function Find-KilnProjectSession {
    param([string]$Token)

    if ($Token -cnotmatch '\A[A-Za-z0-9_-]{43}\z' -or -not $script:KilnProjectSessions.ContainsKey($Token)) { return }
    $session = $script:KilnProjectSessions[$Token]
    if ([DateTimeOffset]::UtcNow -ge $session.expiresAt) {
        [void]$script:KilnProjectSessions.Remove($Token)
        return
    }
    return $session
}

function Add-KilnProjectAudit {
    param($Project, $Session, [string]$At, [string]$Region, [string]$Action, [string]$Outcome, [string]$Reason, [string]$RequestId, $TargetId)

    $entry = [pscustomobject]@{
        id = ('audit-' + [Guid]::NewGuid().ToString('N'))
        requestId = $RequestId
        sessionId = $Session.id
        at = $At
        actor = $Session.actor.id
        action = $Action
        outcome = $Outcome
        reason = $Reason
        projectId = $Project.id
        region = $Region
        targetId = $TargetId
    }
    $Project.audit = @((@($entry) + @($Project.audit)) | Select-Object -First $script:KilnProjectAuditLimit)
}

function ConvertTo-KilnProjectLabels {
    param($Value)

    if ($Value -isnot [pscustomobject]) { throw [ArgumentException]::new('Send labels as an object of text values.') }
    $labels = @($Value.PSObject.Properties | Sort-Object Name -CaseSensitive)
    if ($labels.Count -gt 8) { throw [ArgumentException]::new('Use up to eight labels.') }
    $normalized = [ordered]@{}
    foreach ($label in $labels) {
        if ($label.Name -cnotmatch '\A[a-z][a-z0-9-]{0,31}\z' -or $label.Value -isnot [string] -or
            $label.Value -match '[\p{Cc}\u2028\u2029]' -or $script:KilnProjectUtf8.GetByteCount($label.Value) -gt 64) {
            throw [ArgumentException]::new('Label keys start with a lowercase letter and use letters, digits, or hyphens. Values fit within 64 UTF-8 bytes on one line.')
        }
        $normalized.Add($label.Name, $label.Value)
    }
    return [pscustomobject]$normalized
}

function ConvertTo-KilnProjectObjectKey {
    param($Value)

    if ($Value -isnot [string] -or $Value -ne $Value.Trim() -or $Value.Length -eq 0 -or $Value -match '[\p{Cc}\u2028\u2029]') {
        throw [ArgumentException]::new('Enter a nonempty object key without surrounding whitespace or control characters.')
    }
    $key = $Value.Normalize([Text.NormalizationForm]::FormC)
    if ($script:KilnProjectUtf8.GetByteCount($key) -gt 100) { throw [ArgumentException]::new('Object keys fit within 100 UTF-8 bytes.') }
    return $key
}

function ConvertTo-KilnProjectLegacyVaults {
    param($Value, [string]$Region)

    if ($Value -isnot [array] -or $Value.Count -lt 1 -or $Value.Count -gt 8) {
        throw [ArgumentException]::new('Choose between one and eight legacy vaults to adopt.')
    }
    $vaults = [Collections.Generic.SortedDictionary[string, object]]::new([StringComparer]::Ordinal)
    $names = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($entry in $Value) {
        if (-not (Test-KilnProjectFields $entry @('legacyId', 'name', 'region', 'objects')) -or
            $entry.legacyId -isnot [string] -or $entry.legacyId -cnotmatch '\A[A-Za-z0-9_-]{1,80}\z' -or
            $entry.name -isnot [string] -or $entry.name -cnotmatch '\A[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\z' -or
            $entry.region -isnot [string] -or $entry.region -cne $Region -or
            $entry.objects -isnot [array] -or $entry.objects.Count -gt $script:KilnProjectObjectLimit) {
            throw [ArgumentException]::new('Legacy vaults need a valid ID, vault name, selected region, and up to 64 object metadata rows.')
        }
        if ($vaults.ContainsKey($entry.legacyId) -or -not $names.Add($entry.name)) {
            throw [ArgumentException]::new('Choose distinct legacy vault IDs and names.')
        }
        $objects = [Collections.Generic.SortedDictionary[string, object]]::new([StringComparer]::Ordinal)
        foreach ($item in $entry.objects) {
            if (-not (Test-KilnProjectFields $item @('key', 'size')) -or -not (Test-KilnProjectNumber $item.size 0 512GB)) {
                throw [ArgumentException]::new('Legacy object metadata contains an invalid size or unexpected fields.')
            }
            $key = ConvertTo-KilnProjectObjectKey $item.key
            if ($objects.ContainsKey($key)) { throw [ArgumentException]::new('Legacy vaults cannot include repeated object keys.') }
            $objects.Add($key, [pscustomobject]@{ key = $key; size = $item.size })
        }
        $vaults.Add($entry.legacyId, [pscustomobject]@{
            legacyId = $entry.legacyId
            name = $entry.name
            region = $entry.region
            objects = @($objects.Values | ForEach-Object { $_ })
        })
    }
    foreach ($entry in $vaults.Values) { $entry }
}

function ConvertTo-KilnProjectInput {
    param($Body, $Rule, [string]$Operation)

    if (-not (Test-KilnProjectFields $Body (@('projectId', 'region') + $Rule.fields) $Rule.optional)) {
        throw [ArgumentException]::new('Use the expected fields for this project operation.')
    }
    $inputData = [ordered]@{ projectId = $Body.projectId; region = $Body.region }
    foreach ($name in ($Rule.fields + $Rule.optional)) {
        if ($null -eq $Body.PSObject.Properties[$name]) { continue }
        $value = $Body.$name
        switch -CaseSensitive ($name) {
            'requestKey' {
                if ($value -isnot [string] -or $value -cnotmatch '\A[A-Za-z0-9_-]{16,80}\z') {
                    throw [ArgumentException]::new('Use a unique request key with 16 to 80 letters, numbers, underscores, or hyphens.')
                }
            }
            'vaultId' {
                if ($value -isnot [string] -or $value -cnotmatch '\Avault-[1-9][0-9]{0,14}\z') {
                    throw [ArgumentException]::new('Choose a listed vault ID.')
                }
            }
            'name' {
                if ($value -isnot [string] -or $value -cnotmatch '\A[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\z') {
                    throw [ArgumentException]::new('Vault names use 3 to 63 lowercase letters, digits, or hyphens and begin and end with a letter or digit.')
                }
            }
            'expectedVersion' {
                $minimum = if ($Operation -ceq 'object/put') { 0 } else { 1 }
                if (-not (Test-KilnProjectNumber $value $minimum)) { throw [ArgumentException]::new('Choose a valid expected version.') }
            }
            'labels' { $value = ConvertTo-KilnProjectLabels $value }
            'key' { $value = ConvertTo-KilnProjectObjectKey $value }
            'vaults' { $value = @(ConvertTo-KilnProjectLegacyVaults $value $Body.region) }
            'planToken' {
                if ($value -isnot [string] -or $value -cnotmatch '\A[A-Za-z0-9+/]{43}=\z') {
                    throw [ArgumentException]::new('Use the adoption plan token returned by the preview.')
                }
            }
            'content' {
                if ($value -isnot [string] -or $value -match '[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]' -or
                    $script:KilnProjectUtf8.GetByteCount($value) -gt $script:KilnProjectBodyLimit) {
                    throw [ArgumentException]::new('Object content must be text and fit within 1,024 UTF-8 bytes.')
                }
            }
            'cursor' {
                if ($value -isnot [string] -or $value -cnotmatch '\A[1-9][0-9]{0,14}\z') {
                    throw [ArgumentException]::new('Use the continuation cursor returned by this list.')
                }
                $value = [long]$value
            }
        }
        $inputData.Add($name, $value)
    }
    return $inputData
}

function Get-KilnProjectFingerprint {
    param($InputData)

    $canonical = ConvertTo-Json -InputObject $InputData -Depth 10 -Compress -ErrorAction Stop
    $digest = [Security.Cryptography.SHA256]::Create()
    try { return [Convert]::ToBase64String($digest.ComputeHash($script:KilnProjectUtf8.GetBytes($canonical))) }
    finally { $digest.Dispose() }
}

function Get-KilnProjectVaultSummary {
    param($Vault)

    return [pscustomobject]@{
        id = $Vault.id
        projectId = $Vault.projectId
        region = $Vault.region
        name = $Vault.name
        version = $Vault.version
        labels = $Vault.labels
        objectCount = $Vault.objects.Count
        createdAt = $Vault.createdAt
        updatedAt = $Vault.updatedAt
    }
}

function Get-KilnProjectObjectSummary {
    param($Object, [switch]$IncludeContent)

    $result = [ordered]@{
        key = $Object.key
        size = $Object.size
        version = $Object.version
        createdAt = $Object.createdAt
        updatedAt = $Object.updatedAt
        metadataOnly = [bool]$Object.metadataOnly
    }
    if ($IncludeContent) { $result.content = $Object.content }
    return [pscustomobject]$result
}

function Get-KilnProjectWallet {
    param($Project, [switch]$Ledger)

    $wallet = @{
        grant = $script:KilnProjectGrant
        balance = $script:KilnProjectGrant - $Project.ledger.Count
        spent = $Project.ledger.Count
    }
    if ($Ledger) { $wallet.ledger = @($Project.ledger | Select-Object -Last 40 | Sort-Object balanceAfter) }
    return $wallet
}

function Get-KilnProjectPage {
    param([object[]]$Entries, [long]$Cursor = 0)

    $matchesPage = @($Entries | Where-Object { $_.order -gt $Cursor } | Sort-Object order | Select-Object -First ($script:KilnProjectPageSize + 1))
    $items = @($matchesPage | Select-Object -First $script:KilnProjectPageSize)
    $next = $null
    if ($matchesPage.Count -gt $items.Count) { $next = [string]$items[-1].order }
    return @{ items = $items; nextCursor = $next }
}

function New-KilnProjectVault {
    param($State, $Project, $Region, [string]$Name, [string]$At)

    $State.sequence++
    $vault = [pscustomobject]@{
        id = ('vault-' + $State.sequence)
        order = $State.sequence
        projectId = $Project.id
        region = $Region.id
        name = $Name
        version = 1
        labels = [pscustomobject]@{}
        objects = @()
        createdAt = $At
        updatedAt = $At
    }
    $Project.vaults = @($Project.vaults) + @($vault)
    return $vault
}

function Get-KilnProjectLegacyPlan {
    param($Project, $InputData)

    $remaining = $script:KilnProjectVaultLimit - $Project.vaults.Count
    $items = @(
        foreach ($source in $InputData.vaults) {
            $fingerprint = Get-KilnProjectFingerprint $source
            $earlier = $Project.imports | Where-Object {
                $_.region -ceq $source.region -and $_.legacyId -ceq $source.legacyId
            } | Select-Object -First 1
            $existing = $Project.vaults | Where-Object {
                $_.region -ceq $source.region -and $_.name -ceq $source.name
            } | Select-Object -First 1
            $vaultId = $null
            if ($earlier) {
                $vaultId = $earlier.vaultId
                if ($earlier.fingerprint -cne $fingerprint) {
                    $status = 'conflict'
                    $reason = 'A different snapshot has already been adopted for this legacy ID.'
                }
                elseif (-not $existing -or $existing.id -cne $vaultId) {
                    $status = 'conflict'
                    $reason = 'The previously adopted vault was deleted.'
                }
                else {
                    $status = 'unchanged'
                    $reason = 'This snapshot already points to the shared vault.'
                }
            }
            elseif ($existing) {
                $status = 'conflict'
                $reason = 'A shared vault already uses this name.'
            }
            elseif ($remaining -le 0) {
                $status = 'conflict'
                $reason = 'Adoption would exceed the project vault limit.'
            }
            else {
                $remaining--
                $status = 'create'
                $reason = 'This adds metadata to a new vault with no Bricks charge.'
            }
            [pscustomobject]@{
                source = $source
                fingerprint = $fingerprint
                entry = [pscustomobject]@{
                    legacyId = $source.legacyId
                    name = $source.name
                    region = $source.region
                    objectCount = $source.objects.Count
                    status = $status
                    vaultId = $vaultId
                    reason = $reason
                }
            }
        }
    )
    return @{
        items = $items
        canApply = -not ($items.entry | Where-Object status -CEQ 'conflict' | Select-Object -First 1)
        token = Get-KilnProjectFingerprint ([ordered]@{ projectId = $Project.id; region = $InputData.region; items = $items })
    }
}

function Invoke-KilnProjectLegacyAction {
    param($State, $Project, $Region, [string]$Operation, $InputData, [string]$At, [string]$RequestId)

    $plan = Get-KilnProjectLegacyPlan $Project $InputData
    if ($Operation -ceq 'import/preview') {
        return New-KilnProjectResponse '200 OK' @{
            planToken = $plan.token
            canApply = $plan.canApply
            entries = @($plan.items.entry)
            requestId = $RequestId
        }
    }
    if ($plan.token -cne $InputData.planToken -or -not $plan.canApply) {
        return New-KilnProjectError '409 Conflict' 'import_plan_conflict' 'Preview adoption again and resolve any conflicts before applying.' $RequestId
    }

    $imported = 0
    $summaries = @(
        foreach ($item in $plan.items) {
            if ($item.entry.status -ceq 'unchanged') {
                $vault = $Project.vaults | Where-Object id -CEQ $item.entry.vaultId | Select-Object -First 1
            }
            else {
                $vault = New-KilnProjectVault $State $Project $Region $item.source.name $At
                $vault.objects = @(
                    foreach ($object in $item.source.objects) {
                        $vault.version++
                        [pscustomobject]@{
                            key = $object.key
                            order = $vault.version
                            size = $object.size
                            version = $vault.version
                            content = $null
                            metadataOnly = $true
                            createdAt = $At
                            updatedAt = $At
                        }
                    }
                )
                $Project.imports = @($Project.imports) + @([pscustomobject]@{
                    legacyId = $item.source.legacyId
                    region = $Region.id
                    vaultId = $vault.id
                    fingerprint = $item.fingerprint
                })
                $imported++
            }
            Get-KilnProjectVaultSummary $vault
        }
    )
    return New-KilnProjectResponse '200 OK' @{
        vaults = $summaries
        imported = $imported
        unchanged = $summaries.Count - $imported
        requestId = $RequestId
        replayed = $false
    }
}

function Invoke-KilnProjectAction {
    param($State, $Project, $Scope, $Region, $Session, [string]$Operation, $InputData, [string]$At, [string]$RequestId)

    if ($Operation -ceq 'overview') {
        $page = Get-KilnProjectPage @($Project.vaults | Where-Object region -CEQ $Region.id) $InputData.cursor
        return New-KilnProjectResponse '200 OK' @{
            project = $Scope
            region = $Region
            actor = $Session.actor
            vaults = @($page.items | ForEach-Object { Get-KilnProjectVaultSummary $_ })
            wallet = Get-KilnProjectWallet $Project -Ledger
            audit = @($Project.audit | Where-Object { $_.region -cin @($Region.id, 'project') } | Select-Object -First 80)
            nextCursor = $page.nextCursor
            requestId = $RequestId
        }
    }
    if ($Operation -ceq 'vault/create') {
        if ($Project.vaults.Count -ge $script:KilnProjectVaultLimit) {
            return New-KilnProjectError '409 Conflict' 'quota_exceeded' 'This project has reached its vault limit.' $RequestId
        }
        $other = $Project.vaults | Where-Object { $_.region -ceq $Region.id -and $_.name -ceq $InputData.name } | Select-Object -First 1
        if ($other) { return New-KilnProjectError '409 Conflict' 'vault_exists' 'A vault already uses that name in this project and region.' $RequestId }
        $vault = New-KilnProjectVault $State $Project $Region $InputData.name $At
        return New-KilnProjectResponse '201 Created' @{ vault = Get-KilnProjectVaultSummary $vault; requestId = $RequestId; replayed = $false }
    }
    if ($Operation -cin @('import/preview', 'import/apply')) {
        return Invoke-KilnProjectLegacyAction $State $Project $Region $Operation $InputData $At $RequestId
    }
    $vault = $Project.vaults | Where-Object { $_.id -ceq $InputData.vaultId -and $_.region -ceq $Region.id } | Select-Object -First 1
    if (-not $vault) { return New-KilnProjectError '404 Not Found' 'vault_not_found' 'The vault was not found in this project and region.' $RequestId }

    if ($Operation -ceq 'vault/get') {
        $page = Get-KilnProjectPage $vault.objects $InputData.cursor
        return New-KilnProjectResponse '200 OK' @{
            vault = Get-KilnProjectVaultSummary $vault
            objects = @($page.items | ForEach-Object { Get-KilnProjectObjectSummary $_ })
            nextCursor = $page.nextCursor
            requestId = $RequestId
        }
    }
    if ($Operation -cin @('vault/update', 'vault/delete')) {
        if ($vault.version -ne $InputData.expectedVersion) {
            return New-KilnProjectError '409 Conflict' 'stale_version' 'The vault changed. Read its current version and try again.' $RequestId
        }
        if ($Operation -ceq 'vault/delete') {
            if ($vault.objects.Count) { return New-KilnProjectError '409 Conflict' 'vault_not_empty' 'Remove the vault objects before deleting the vault.' $RequestId }
            $Project.vaults = @($Project.vaults | Where-Object id -CNE $vault.id)
            return New-KilnProjectResponse '200 OK' @{ vaultId = $vault.id; deleted = $true; requestId = $RequestId; replayed = $false }
        }
        $vault.labels = $InputData.labels
        $vault.updatedAt = $At
        $vault.version++
        return New-KilnProjectResponse '200 OK' @{ vault = Get-KilnProjectVaultSummary $vault; requestId = $RequestId; replayed = $false }
    }

    $object = $vault.objects | Where-Object { [string]::Equals($_.key, $InputData.key, [StringComparison]::Ordinal) } | Select-Object -First 1
    if (-not $object -and $Operation -cne 'object/put') {
        return New-KilnProjectError '404 Not Found' 'object_not_found' 'The object was not found in this vault.' $RequestId
    }
    if ($Operation -ceq 'object/get') {
        return New-KilnProjectResponse '200 OK' @{ object = Get-KilnProjectObjectSummary $object -IncludeContent; requestId = $RequestId }
    }

    $currentVersion = if ($object) { $object.version } else { 0 }
    if ($InputData.Contains('expectedVersion') -and $InputData.expectedVersion -ne $currentVersion) {
        return New-KilnProjectError '409 Conflict' 'stale_version' 'The object changed. Read its current version and try again.' $RequestId
    }
    if ($Operation -ceq 'object/delete') {
        $vault.objects = @($vault.objects | Where-Object { -not [string]::Equals($_.key, $InputData.key, [StringComparison]::Ordinal) })
        $vault.version++
        $vault.updatedAt = $At
        return New-KilnProjectResponse '200 OK' @{ key = $object.key; vault = Get-KilnProjectVaultSummary $vault; deleted = $true; requestId = $RequestId; replayed = $false }
    }
    if (-not $object -and $vault.objects.Count -ge $script:KilnProjectObjectLimit) {
        return New-KilnProjectError '409 Conflict' 'quota_exceeded' 'This vault has reached its object limit.' $RequestId
    }
    $balance = $script:KilnProjectGrant - $Project.ledger.Count
    if ($balance -lt 1) { return New-KilnProjectError '409 Conflict' 'insufficient_bricks' 'This project needs one Brick to write an object.' $RequestId }

    $vault.version++
    $vault.updatedAt = $At
    if (-not $object) {
        $object = [pscustomobject]@{ key = $InputData.key; order = $vault.version; size = 0; version = 0; content = $null; metadataOnly = $false; createdAt = $At; updatedAt = $At }
        $vault.objects = @($vault.objects) + @($object)
    }
    $object.size = $script:KilnProjectUtf8.GetByteCount($InputData.content)
    $object.content = $InputData.content
    $object.metadataOnly = $false
    $object.version = $vault.version
    $object.updatedAt = $At
    $charge = [pscustomobject]@{
        id = ('usage-' + [Guid]::NewGuid().ToString('N'))
        at = $At
        requestId = $RequestId
        projectId = $Project.id
        region = $Region.id
        vaultId = $vault.id
        delta = -1
        balanceAfter = $balance - 1
        reason = 'Object write'
    }
    $Project.ledger = @($Project.ledger) + @($charge)
    return New-KilnProjectResponse '200 OK' @{
        object = Get-KilnProjectObjectSummary $object
        vault = Get-KilnProjectVaultSummary $vault
        wallet = Get-KilnProjectWallet $Project
        requestId = $RequestId
        replayed = $false
    }
}

function Invoke-ProjectsCoordinator {
    param([string]$Method, [string]$Path, $Body, [string]$Token)

    $requestId = 'request-' + [Guid]::NewGuid().ToString('N')
    if (-not $Path.StartsWith($script:KilnProjectApi, [StringComparison]::Ordinal)) {
        return New-KilnProjectError '404 Not Found' 'unknown_operation' 'Project endpoint not found.' $requestId
    }
    $operation = $Path.Substring($script:KilnProjectApi.Length)
    if ($operation -cnotin (@('actors', 'session', 'signout') + @($script:KilnProjectOperations.Keys))) {
        return New-KilnProjectError '404 Not Found' 'unknown_operation' 'Project endpoint not found.' $requestId
    }
    $expected = if ($operation -ceq 'actors') { 'GET' } else { 'POST' }
    if ($Method -cne $expected) {
        return New-KilnProjectError '405 Method Not Allowed' 'wrong_method' "Use $expected for this project operation." $requestId
    }
    if ($operation -ceq 'actors') {
        return New-KilnProjectResponse '200 OK' @{
            actors = $script:KilnProjectActors
            projects = $script:KilnProjectDirectory
            regions = $script:KilnProjectRegions
            requestId = $requestId
        }
    }
    if ($operation -ceq 'session') { return Start-KilnProjectSession $Body $requestId }
    $session = Find-KilnProjectSession $Token
    if (-not $session) { return New-KilnProjectError '401 Unauthorized' 'session_required' 'Start a new project training session.' $requestId }
    if ($operation -ceq 'signout') {
        if (-not (Test-KilnProjectFields $Body @())) { return New-KilnProjectError '400 Bad Request' 'invalid_request' 'Send an empty request to sign out.' $requestId }
        [void]$script:KilnProjectSessions.Remove($Token)
        return New-KilnProjectResponse '200 OK' @{ signedOut = $true; requestId = $requestId }
    }
    if ($Body -isnot [pscustomobject] -or $Body.projectId -isnot [string] -or $Body.region -isnot [string]) {
        return New-KilnProjectError '400 Bad Request' 'invalid_scope' 'Choose a listed project and region.' $requestId
    }
    $scope = Get-KilnProjectScope $Body.projectId $session.actor
    $region = $script:KilnProjectRegions | Where-Object id -CEQ $Body.region | Select-Object -First 1
    if (-not $scope -or -not $region) { return New-KilnProjectError '400 Bad Request' 'invalid_scope' 'Choose a listed project and region.' $requestId }

    $at = [DateTimeOffset]::UtcNow.ToString('o')
    $rule = $script:KilnProjectOperations[$operation]
    if (-not $scope.access -or (($rule.write -or $rule.writeAccess) -and $scope.access -cne 'write')) {
        $state = Copy-KilnProjectState
        $project = Find-KilnProjectData $state $scope.id
        $target = $null
        if ($Body.vaultId -is [string] -and $Body.vaultId -cmatch '\Avault-[1-9][0-9]{0,14}\z') { $target = $Body.vaultId }
        $reason = if ($scope.access) { 'This training role has read-only access in the requested project.' } else { 'This training role has no access to the requested project.' }
        Add-KilnProjectAudit $project $session $at $region.id $operation 'denied' $reason $requestId $target
        $response = New-KilnProjectError '403 Forbidden' 'access_denied' $reason $requestId
        return Complete-KilnProjectTransaction $state $response $requestId
    }
    try { $inputData = ConvertTo-KilnProjectInput $Body $rule $operation }
    catch [ArgumentException] { return New-KilnProjectError '400 Bad Request' 'invalid_request' $_.Exception.Message $requestId }
    catch [Management.Automation.MethodInvocationException] {
        if ($_.Exception.InnerException -is [ArgumentException]) {
            return New-KilnProjectError '400 Bad Request' 'invalid_request' 'Use valid UTF-8 text for project values.' $requestId
        }
        throw
    }

    $current = Find-KilnProjectData $script:KilnProjectState $scope.id
    if (-not $rule.write) {
        return Invoke-KilnProjectAction $script:KilnProjectState $current $scope $region $session $operation $inputData $at $requestId
    }
    $fingerprint = Get-KilnProjectFingerprint $inputData
    $previous = $current.replays | Where-Object {
        $_.actor -ceq $session.actor.id -and $_.region -ceq $region.id -and $_.operation -ceq $operation -and $_.key -ceq $inputData.requestKey
    } | Select-Object -First 1
    if ($previous -and $previous.fingerprint -ceq $fingerprint) {
        $replayed = @{ replayed = $true }
        foreach ($property in $previous.data.PSObject.Properties) {
            if ($property.Name -cne 'replayed') { $replayed.Add($property.Name, $property.Value) }
        }
        return New-KilnProjectResponse $previous.status $replayed
    }
    $state = Copy-KilnProjectState
    $project = Find-KilnProjectData $state $scope.id
    $response = if ($previous) {
        New-KilnProjectError '409 Conflict' 'request_key_conflict' 'This request key was used with different input for this operation. Use a new key for a new action.' $requestId
    }
    elseif ($project.replays.Count -ge $script:KilnProjectReplayLimit) {
        New-KilnProjectError '409 Conflict' 'request_history_limit' 'This project reached its safe request history limit.' $requestId
    }
    else {
        Invoke-KilnProjectAction $state $project $scope $region $session $operation $inputData $at $requestId
    }
    $target = if ($response.data.vault) { $response.data.vault.id } else { $inputData.vaultId }
    if ($response.status -cmatch '\A2[0-9]{2} ') {
        $project.replays = @($project.replays) + @([pscustomobject]@{
            actor = $session.actor.id
            region = $region.id
            operation = $operation
            key = $inputData.requestKey
            fingerprint = $fingerprint
            status = $response.status
            data = [pscustomobject]$response.data
        })
        Add-KilnProjectAudit $project $session $at $region.id $operation 'succeeded' 'Project action completed.' $requestId $target
    }
    else {
        Add-KilnProjectAudit $project $session $at $region.id $operation 'rejected' $response.data.error $requestId $target
    }
    return Complete-KilnProjectTransaction $state $response $requestId
}
