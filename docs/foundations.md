# AWS infrastructure and control planes

AWS exposes physical capacity through service APIs. An AWS account owns resources and provides an administrative boundary. An AWS Region determines where most resources live. IAM determines which principal can act on a resource. VPC routing and network controls determine whether packets can reach a network interface. These boundaries apply together when you launch an instance, publish an application, or diagnose an access error. [AWS Fault Isolation Boundaries](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/), [AWS Organizations](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_introduction.html), [Amazon VPC](https://docs.aws.amazon.com/vpc/latest/userguide/what-is-amazon-vpc.html)

## From physical infrastructure to service endpoints

| Boundary | What AWS publishes | What you configure |
| --- | --- | --- |
| Partition | A group of Regions with its own IAM boundary. Examples include commercial (`aws`), China (`aws-cn`), GovCloud (US) (`aws-us-gov`), and European Sovereign Cloud (`aws-eusc`). | Use the credentials, account, and endpoint for the same partition. [AWS partitions](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/partitions.html) |
| Region | A geographic fault boundary with multiple Availability Zones. AWS interconnects Regions through its global network. | Choose placement based on data residency, end-user latency, service availability, and recovery needs. Create copies or configure replication for a second Region where required. [AWS Regions](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/regions.html) |
| Availability Zone | One or more data centers with independent infrastructure and redundant connections. High-bandwidth metro fiber links zones in the same Region. AWS staggers its own service updates across zones to reduce correlated failures. | Put redundant application capacity in at least two zones when the workload requires zone-level resilience. Use AZ IDs such as `use1-az1` to match physical zones across accounts, since some accounts map AZ names differently. [Availability Zone design](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/availability-zones.html), [AZ IDs](https://docs.aws.amazon.com/global-infrastructure/latest/regions/aws-availability-zones.html) |
| Point of presence | A location in AWS's distributed edge network. Services such as Amazon CloudFront, Route 53, and AWS Global Accelerator serve traffic from different portions of this network. | Choose a distribution, DNS zone, or accelerator and configure its origin or endpoints. [Points of presence](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/points-of-presence.html) |
| Local Zone | An extension of a parent Region that brings selected compute, storage, and network services nearer to a metropolitan area. | Opt in where required and create a subnet in the Local Zone. Select only services and instance types available in that location. [AWS Local Zones](https://docs.aws.amazon.com/local-zones/latest/ug/what-is-aws-local-zones.html) |
| Wavelength Zone | Infrastructure close to users on telecommunications networks, associated with a parent Region. | Create a Wavelength subnet and configure carrier connectivity for a low-latency workload where supported. [AWS Wavelength](https://docs.aws.amazon.com/wavelength/latest/developerguide/what-is-wavelength.html) |
| Outpost | AWS-managed hardware at a customer site, homed to an AZ in its parent Region. | Provision supported resources on the Outpost and plan the service link to the Region and local network connectivity. [How AWS Outposts works](https://docs.aws.amazon.com/outposts/latest/userguide/how-outposts-works.html) |

An EC2 instance and its EBS volume are examples of resources placed in an AZ. A VPC spans the Region, while a subnet belongs to one AZ. A general-purpose S3 bucket stores its data in a chosen Region, subject to any replication you configure and the redundancy characteristics of its storage class. IAM and CloudFront are global service experiences within their supported partitions. The data plane can be distributed independently of the administrative endpoint. For example, AWS documents a control plane in `us-east-1` for commercial CloudFront and edge locations that deliver content. [Zonal services](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/zonal-services.html), [Regional services](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/regional-services.html), [Global services](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/global-services.html), [Amazon S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html)

### Example hardware design for EC2

The AWS Nitro System moves host management and much of the input/output work to dedicated Nitro Cards. A Nitro Controller coordinates server components and establishes a hardware root of trust. The Nitro Security Chip helps enforce firmware integrity and controls the release of the main system board during validated boot. When the Nitro Hypervisor is used, it partitions host CPU and memory and assigns virtual functions to instances. Nitro Cards provide interfaces such as ENA for networking and NVMe for supported block storage. Bare-metal options can use the same offloaded infrastructure without the Nitro Hypervisor serving customer VMs. [Components of the Nitro System](https://docs.aws.amazon.com/whitepapers/latest/security-design-of-aws-nitro-system/the-components-of-the-nitro-system.html)

AWS documents the sequence for attaching an encrypted EBS volume to a running Nitro instance. The volume and instance occupy the same AZ. These steps connect an administrative request to a device the guest can use. [Attaching EBS volumes](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-attaching-volume.html), [Nitro EBS attachment walkthrough](https://docs.aws.amazon.com/whitepapers/latest/security-design-of-aws-nitro-system/putting-the-pieces-together-ebs-volume-attachment.html)

1. The operator requests `AttachVolume` on the EC2 API. After identity and permission checks, EC2 coordinates with the EBS control plane and the Nitro Controller.
2. EC2 allocates the card resources for an NVMe device. EBS supplies the storage connection details and the volume's encrypted data key. KMS participates in making that key available to the specific Nitro Card, which holds the decrypted data key in volatile memory while the volume is in use.
3. The guest sees a new NVMe block device after a hot-plug event. Subsequent block operations travel through the Nitro Card to EBS storage servers, and the card can perform the volume's block encryption. [Nitro EBS attachment walkthrough](https://docs.aws.amazon.com/whitepapers/latest/security-design-of-aws-nitro-system/putting-the-pieces-together-ebs-volume-attachment.html)

AWS publishes service contracts, architecture characteristics, and selected engineering designs. Exact facility details, internal source code, fleet inventory, and implementation-specific placement decisions are outside the public sources used here. Public designs such as Nitro are examples of how AWS builds particular systems. [AWS Global Infrastructure](https://aws.amazon.com/about-aws/global-infrastructure/), [Amazon Builders’ Library](https://builder.aws.com/learn/topics/builders-library)

## What happens when you use the console

The AWS Management Console is a web application that brings individual service consoles together. Unified Navigation provides service search, favorites, account and billing access, notifications, and CloudShell. On a resource page, the current account, role, and Region determine the context for service operations. AWS CLI and SDK clients select service endpoints for a configured Region or use a service-specific endpoint. [AWS Management Console](https://docs.aws.amazon.com/awsconsolehelpdocs/latest/gsg/what-is.html), [AWS service endpoints](https://docs.aws.amazon.com/general/latest/gr/rande.html)

The Region selector changes where the EC2 console looks for resources. The instance stays in its original Region when you change the selection. AWS Global View offers a cross-Region inventory for selected EC2 and VPC resource types, and some Regions require account opt-in before you can use them. [EC2 Region selection](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/using-regions-availability-zones-setup.html), [AWS Global View](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/global-view.html), [Managing AWS Region opt-in](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-regions.html)

```mermaid
flowchart LR
    Operator[Operator] --> Console[Management Console]
    Operator --> CLI[AWS CLI or SDK]
    Console --> Context[Account and role session]
    CLI --> Context
    Context --> Endpoint[AWS service endpoint]
    Endpoint --> Auth[Authentication and authorization]
    Auth --> Control[Service control plane]
    Control --> Config[Resource state and configuration]
    Config --> Runtime[Service data plane]
    Endpoint -. supported audit events .-> CloudTrail[CloudTrail]
```

This diagram illustrates an administrative request. Data-plane requests use the corresponding service interface, such as a DNS query to a Route 53 name server or a client uploading an object to S3. [Control planes and data planes](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/control-planes-and-data-planes.html), [How CloudTrail works](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/how-cloudtrail-works.html)

1. **Choose an identity and placement.** A federated operator obtains a role session. Organizations can assign workforce identities role access through IAM Identity Center. Most service resources are scoped to an account and Region. Global services have service-specific endpoints and administration scope. [IAM Identity Center](https://docs.aws.amazon.com/singlesignon/latest/userguide/what-is.html), [AWS service endpoints](https://docs.aws.amazon.com/general/latest/gr/rande.html)
2. **Authenticate an API request.** For signed CLI or SDK requests, the client normally uses Signature Version 4. It canonicalizes the request, derives a signing key scoped to the date, service, and Region, and transmits the signature. Temporary credentials also carry a security token. SigV4a extends signing to multi-Region operations where supported. [AWS signing protocols](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv.html), [Temporary credentials](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp.html)
3. **Authorize the action.** AWS evaluates the applicable identity and resource policies, any organization guardrails, and the request context. Creating an EC2 instance can require permission for several referenced resource types, including the image, subnet, volume, and security group. Attaching an instance profile can also require permission to pass its role. [Policy evaluation](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic.html), [Service Authorization Reference](https://docs.aws.amazon.com/service-authorization/latest/reference/reference.html), [PassRole](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_passrole.html)
4. **Apply the service operation.** For EC2, `RunInstances` can coordinate host capacity, subnet placement, network interfaces, security groups, volumes, and an optional instance profile. AWS exposes instance states such as `pending`, `running`, and `terminated`. The caller can use a describe operation to follow the transition. [RunInstances](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_RunInstances.html), [EC2 instance states](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-lifecycle.html)
5. **Refresh and observe.** EC2 documents eventual consistency, so a newly created resource can take time to appear to every subsequent request. A list may return paginated results. For supported operations, an idempotency token lets a caller retry the same request safely. Check both quota and capacity when investigating a launch failure, since these are separate constraints. [EC2 eventual consistency](https://docs.aws.amazon.com/ec2/latest/devguide/eventual-consistency.html), [EC2 idempotency](https://docs.aws.amazon.com/ec2/latest/devguide/ec2-api-idempotency.html), [CLI pagination](https://docs.aws.amazon.com/cli/latest/userguide/cli-usage-pagination.html), [Service Quotas](https://docs.aws.amazon.com/servicequotas/latest/userguide/intro.html)

The control plane applies administrative changes. The data plane does the service's ongoing work. An EC2 guest continues running, an attached EBS volume serves reads and writes, and Route 53 answers DNS queries using the configuration already delivered to its data plane. AWS calls this resilience pattern *static stability*. In a multi-AZ application, pre-provisioning healthy targets lets a load balancer route traffic to existing capacity during an AZ impairment. [Static stability](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/static-stability.html), [Zonal services](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/zonal-services.html)

## Ownership, identity, and permissions

An AWS account contains IAM identities, resource ownership, and usage attributed to that account. AWS Organizations groups accounts under an organization root and optionally nested organizational units. The management account administers consolidated billing and organization governance. A member account can be assigned delegated administration for a service that supports it. Teams can place different environments in separate accounts to control access and the scope of operational changes. [AWS Organizations](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_introduction.html)

An IAM user is an account identity. An IAM role is an identity that trusted principals can assume. The role's trust policy identifies which principals can assume it, and its permissions policies describe the actions its sessions can perform. STS issues temporary credentials. An EC2 application commonly receives a role through an instance profile, and a Lambda function receives a role through its execution-role configuration. AWS recommends federation and temporary credentials for workforce users, IAM roles for workloads, least privilege, and MFA. [IAM best practices](https://docs.aws.amazon.com/IAM/latest/UserGuide/best-practices.html), [EC2 IAM roles](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/iam-roles-for-amazon-ec2.html), [Lambda execution roles](https://docs.aws.amazon.com/lambda/latest/dg/lambda-intro-execution-role.html)

| Policy type | Role in a decision |
| --- | --- |
| Identity-based policy | Grants permissions through a user, group, or role. Statements specify actions, resources, effects, and optional conditions. [IAM policies](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies.html) |
| Resource-based policy | Attaches to a supported resource and includes principals. A bucket policy is an example. Cross-account access generally requires authorization on both the calling and resource sides. [Cross-account evaluation](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic-cross-account.html) |
| Permissions boundary | Limits what identity-based policies can grant a user or role. A resource policy's effect also depends on the form of principal ARN it grants to. [Permissions boundaries](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_boundaries.html) |
| Session policy | Restricts an individual temporary session within the role's permissions. [IAM policies](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies.html) |
| Service control policy (SCP) | Sets an organization permissions ceiling for principals in affected member accounts. The principal still needs a grant from the appropriate IAM or resource policy. [SCPs](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps.html) |
| Resource control policy (RCP) | Sets an organization permissions ceiling around supported resources in affected member accounts. It can cover access attempts by external principals. [RCPs](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_rcps.html) |

Access begins with an implicit deny. AWS looks for a valid grant under the policy types that apply, and an applicable explicit deny overrides an allow. The exact evaluation depends on the resource, the principal type, the account boundary, and service-specific rules. AWS KMS key policies are an example of an authorization layer to check when a request uses a KMS-encrypted resource. [IAM policy evaluation](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic.html), [KMS key policies](https://docs.aws.amazon.com/kms/latest/developerguide/key-policies.html)

ARNs name resources using service-specific formats. The `Region` or `account-id` field can be empty. These examples use illustrative resource identifiers. [ARN reference](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference-arns.html)

| Resource | Example ARN |
| --- | --- |
| EC2 instance | `arn:aws:ec2:ap-south-1:111122223333:instance/i-0123456789abcdef0` |
| IAM role | `arn:aws:iam::111122223333:role/LabReadOnly` |
| S3 bucket | `arn:aws:s3:::example-practice-assets` |
| S3 object | `arn:aws:s3:::example-practice-assets/report.csv` |

An example request from an EC2 application to an S3 bucket combines several controls. The application uses temporary credentials from its role. DNS and routing deliver the request to an S3 endpoint. S3 checks the caller, bucket policies, and relevant account controls. A bucket using an AWS KMS key introduces the key's authorization requirements. Each layer has its own evidence when a request fails. [EC2 IAM roles](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/iam-roles-for-amazon-ec2.html), [S3 block public access](https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html), [KMS key policies](https://docs.aws.amazon.com/kms/latest/developerguide/key-policies.html)

## How VPC networking connects resources

Each VPC has IP address ranges expressed as CIDR blocks. A subnet takes an address range from the VPC and lives in one AZ. An elastic network interface, or ENI, holds private addresses and can have security groups. An Amazon-provided IPv4 subnet reserves its first four addresses and its last address. A default VPC includes public subnets and an internet gateway. A custom VPC lets you choose the subnet layout and routing explicitly. [Subnet basics](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-subnet-basics.html), [Subnet sizing](https://docs.aws.amazon.com/vpc/latest/userguide/subnet-sizing.html), [Elastic network interfaces](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/using-eni.html), [Default VPCs](https://docs.aws.amazon.com/vpc/latest/userguide/default-vpc.html)

| Component | How traffic uses it |
| --- | --- |
| Route table | Chooses where to send packets based on destination. Matching is normally longest-prefix first. For example, `10.20.0.0/16` is more specific than `0.0.0.0/0`. Check the subnet association, the target, and the return route. [Route tables](https://docs.aws.amazon.com/vpc/latest/userguide/VPC_Route_Tables.html), [Route priority](https://docs.aws.amazon.com/vpc/latest/userguide/route-tables-priority.html) |
| Internet gateway | Connects a VPC to internet routing. Direct IPv4 access requires an appropriate route and a public IPv4 address or Elastic IP for an EC2 instance, plus permission through the relevant network controls. [Internet gateways](https://docs.aws.amazon.com/vpc/latest/userguide/VPC_Internet_Gateway.html) |
| NAT gateway | Supports connections initiated from private addresses. A zonal public NAT gateway can reach the internet via an internet gateway. AWS also offers a regional public NAT mode with automatic AZ expansion. Private NAT is a zonal option for private connectivity. [NAT gateways](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html), [Regional NAT gateways](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateways-regional.html) |
| Egress-only internet gateway | Permits outbound IPv6 connections and the corresponding response traffic. [Egress-only internet gateway](https://docs.aws.amazon.com/vpc/latest/userguide/egress-only-internet-gateway.html) |
| Security group | Enforces allow rules on associated interfaces and tracks connections. Reply traffic for an allowed connection is handled by the stateful rules. A supported security-group reference can express that one application tier accepts traffic from another tier. [Security groups](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html) |
| Network ACL | Applies ordered allow or deny rules at a subnet boundary. ACLs are stateless, so the request and response both need matching rules. [Network ACLs](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-network-acls.html) |
| Gateway endpoint | Adds routes for S3 or DynamoDB through a VPC endpoint. Endpoint policies can constrain access where supported. [Gateway endpoints](https://docs.aws.amazon.com/vpc/latest/privatelink/gateway-endpoints.html) |
| Interface endpoint | Places private endpoint interfaces in selected subnets through AWS PrivateLink. With private DNS enabled when supported, service names resolve to those endpoint IPs from the VPC. [Interface endpoints](https://docs.aws.amazon.com/vpc/latest/privatelink/create-interface-endpoint.html) |
| VPC peering | Connects two VPCs by private routing where address ranges allow it. Each peer sets routes for the other. A third VPC needs its own connection to use a peered route. [VPC peering](https://docs.aws.amazon.com/vpc/latest/peering/what-is-vpc-peering.html) |
| Transit Gateway | Acts as a routing hub for supported VPC and hybrid attachments. Separate transit gateway route tables let operators control which attachments can exchange traffic. [Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/what-is-transit-gateway.html) |
| Site-to-Site VPN and Direct Connect | Site-to-Site VPN uses encrypted tunnels. Direct Connect uses dedicated connectivity between your network and an AWS Direct Connect location, with virtual interfaces for the intended destinations. [Site-to-Site VPN](https://docs.aws.amazon.com/vpn/latest/s2svpn/VPC_VPN.html), [Direct Connect](https://docs.aws.amazon.com/directconnect/latest/UserGuide/Welcome.html) |

### Trace a request through a two-AZ web application

```mermaid
flowchart LR
    Client[Browser] -. DNS query .-> DNS[Route 53 hosted zone]
    DNS -. DNS response .-> Client
    Client --> LB[Public Application Load Balancer]
    LB --> WebA[Private app target in AZ A]
    LB --> WebB[Private app target in AZ B]
    WebA --> DB[Private RDS endpoint]
    WebB --> DB
    WebA --> EP[S3 gateway endpoint]
    WebB --> EP
    EP --> S3[Regional S3 bucket]
```

1. Route 53 resolves the application's name to its configured destination, such as an Application Load Balancer. The browser connects to the load balancer listener. The listener selects a target group and the load balancer routes to an eligible target. [Route 53 routing destinations](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/traffic-policies.html), [Application Load Balancers](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/introduction.html)
2. The load balancer's security group permits the intended listener traffic. The app targets' security group permits the application port from the load balancer group, and the database's security group permits its engine port from the app group. The RDS DB subnet group provides placement options in at least two AZs for standard Regional deployments. The deployment type determines the actual replication and failover behavior. [VPC security groups](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html), [RDS in a VPC](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_VPC.WorkingWithRDSInstanceinaVPC.html)
3. To fetch an object, the app sends a signed HTTPS request using an IAM role. An S3 gateway endpoint provides a private route for the app subnet. IAM and S3 evaluate access when the request reaches the service. [S3 gateway endpoints](https://docs.aws.amazon.com/vpc/latest/privatelink/gateway-endpoints.html), [AWS request signing](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv.html)

For diagnosis, follow the specific request. Reachability Analyzer checks the modeled path between supported resources and can identify a blocking configuration component. VPC Flow Logs supply observed IP traffic metadata such as source, destination, and accept/reject status. Target group health, application logs, and database logs provide separate evidence about what happened after network connectivity. [Reachability Analyzer](https://docs.aws.amazon.com/vpc/latest/reachability/what-is-reachability-analyzer.html), [VPC Flow Logs](https://docs.aws.amazon.com/vpc/latest/userguide/flow-logs.html), [Application Load Balancers](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/introduction.html)

## Shared responsibility and operational evidence

AWS secures the facilities, hardware, network infrastructure, and virtualization stack underlying its services. The customer secures its data, identities, and configuration. On EC2, customer duties also include guest OS patching, installed application updates, and security-group configuration. With S3, AWS runs the underlying storage platform and the customer manages its data, access, and applicable protection settings. The service and its configuration determine the exact boundary. [AWS Shared Responsibility Model](https://aws.amazon.com/compliance/shared-responsibility-model/)

| Question | Evidence |
| --- | --- |
| Who attempted an administrative change? | CloudTrail event history exposes recent management events by account and Region for up to 90 days. Trails and event data stores support additional collection and longer retention. Object-level S3 API events require applicable data-event logging. [CloudTrail event history](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/view-cloudtrail-events.html) |
| What configuration changed over time? | AWS Config records configuration and relationships for supported resource types and evaluates configured rules. [AWS Config](https://docs.aws.amazon.com/config/latest/developerguide/WhatIsConfig.html) |
| How is the running workload behaving? | CloudWatch provides service and application metrics, logs, dashboards, and alarms. Inspect them alongside CloudTrail to correlate a change with an operational symptom. [CloudTrail and CloudWatch decision guide](https://docs.aws.amazon.com/decision-guides/latest/decision-guides/cloudtrail-or-cloudwatch.html) |
| Which security signals need triage? | GuardDuty detects threats, Inspector assesses vulnerabilities, Macie identifies sensitive data exposure, and Security Hub correlates signals and security posture findings. A finding can provide the resource and context to investigate in the other evidence sources. [AWS Security Hub](https://docs.aws.amazon.com/securityhub/latest/userguide/what-is-securityhub-v2.html) |

For current location counts and service endpoints, consult the live AWS references. Research sources checked December 8, 2026. [AWS Global Infrastructure](https://aws.amazon.com/about-aws/global-infrastructure/), [AWS General Reference](https://docs.aws.amazon.com/general/latest/gr/rande.html)
