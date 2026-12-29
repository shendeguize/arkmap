package arkmap

import (
	"encoding/json"
	"fmt"
	"time"
)

type Source struct {
	Type        string `json:"type"`
	Title       string `json:"title"`
	URL         string `json:"url"`
	Author      string `json:"author,omitempty"`
	PublishedAt string `json:"published_at,omitempty"`
	AccessedAt  string `json:"accessed_at"`
	Note        string `json:"note,omitempty"`
}

type Review struct {
	SourceIssue         *int    `json:"source_issue"`
	ReviewedBy          *string `json:"reviewed_by"`
	ApprovedPayloadHash *string `json:"approved_payload_hash"`
	PublishedVersion    *string `json:"published_version"`
	PublishedAt         *string `json:"published_at,omitempty"`
}

type Store struct {
	ID                  string   `json:"id"`
	Name                string   `json:"name"`
	City                string   `json:"city"`
	CityName            string   `json:"city_name"`
	Mall                string   `json:"mall"`
	Floor               string   `json:"floor"`
	Address             string   `json:"address"`
	Latitude            float64  `json:"latitude"`
	Longitude           float64  `json:"longitude"`
	CoordinateSystem    string   `json:"coordinate_system"`
	CoordinatePrecision string   `json:"coordinate_precision"`
	Status              string   `json:"status"`
	ArknightsLevel      string   `json:"arknights_level"`
	ProductTypes        []string `json:"product_types"`
	Verification        string   `json:"verification"`
	LastVerifiedAt      string   `json:"last_verified_at"`
	UpdatedAt           string   `json:"updated_at"`
	Sources             []Source `json:"sources"`
	Review              *Review  `json:"review,omitempty"`
	Notes               string   `json:"notes,omitempty"`
}

type Observation struct {
	ID           string   `json:"id"`
	StoreID      string   `json:"store_id"`
	BoxIDs       []string `json:"box_ids"`
	ProductTypes []string `json:"product_types"`
	ObservedAt   string   `json:"observed_at"`
	SourceType   string   `json:"source_type"`
	SourceTitle  string   `json:"source_title"`
	SourceURL    string   `json:"source_url"`
	SourceAuthor string   `json:"source_author,omitempty"`
	Verification string   `json:"verification"`
	Freshness    string   `json:"freshness,omitempty"`
	UpdatedAt    string   `json:"updated_at"`
	Notes        string   `json:"notes,omitempty"`
}

type Box struct {
	ID                 string   `json:"id"`
	Series             string   `json:"series"`
	BoxNo              string   `json:"box_no"`
	Name               string   `json:"name"`
	ProductType        string   `json:"product_type"`
	Status             string   `json:"status"`
	ReleaseDate        string   `json:"release_date,omitempty"`
	Operators          []string `json:"operators,omitempty"`
	OperatorsNote      string   `json:"operators_note,omitempty"`
	DesignsPerBox      *int     `json:"designs_per_box,omitempty"`
	OperatorsPerSeries *int     `json:"operators_per_series,omitempty"`
	Probability        string   `json:"probability,omitempty"`
	BoxSpec            string   `json:"box_spec,omitempty"`
	UpdatedAt          string   `json:"updated_at"`
	Notes              string   `json:"notes,omitempty"`
	Sources            []Source `json:"sources"`
}

type Data struct {
	Stores       []Store       `json:"stores"`
	Observations []Observation `json:"observations"`
	Boxes        []Box         `json:"boxes"`
}

type StoreSummary struct {
	ID                  string   `json:"id"`
	Name                string   `json:"name"`
	City                string   `json:"city"`
	CityName            string   `json:"city_name"`
	Mall                string   `json:"mall"`
	Floor               string   `json:"floor"`
	Address             string   `json:"address"`
	Latitude            float64  `json:"latitude"`
	Longitude           float64  `json:"longitude"`
	CoordinatePrecision string   `json:"coordinate_precision"`
	Status              string   `json:"status"`
	ArknightsLevel      string   `json:"arknights_level"`
	ProductTypes        []string `json:"product_types"`
	Verification        string   `json:"verification"`
	LastVerifiedAt      string   `json:"last_verified_at"`
	UpdatedAt           string   `json:"updated_at"`
	SourceCount         int      `json:"source_count"`
	ObservationCount    int      `json:"observation_count"`
	BoxIDs              []string `json:"box_ids"`
}

type CityPackage struct {
	City             string         `json:"city"`
	CityName         string         `json:"city_name"`
	Version          string         `json:"version"`
	GeneratedAt      string         `json:"generated_at"`
	UpdatedAt        string         `json:"updated_at"`
	StoreCount       int            `json:"store_count"`
	ObservationCount int            `json:"observation_count"`
	Stores           []StoreSummary `json:"stores"`
	Observations     []Observation  `json:"observations"`
}

type BoxCatalog struct {
	Version     string `json:"version"`
	GeneratedAt string `json:"generated_at"`
	Boxes       []Box  `json:"boxes"`
}

type StoreDetail struct {
	Store
	Observations []Observation `json:"observations"`
	Boxes        []Box         `json:"boxes"`
}

type ManifestCounts struct {
	Stores        int `json:"stores"`
	VisibleStores int `json:"visible_stores"`
	Observations  int `json:"observations"`
	Boxes         int `json:"boxes"`
	Cities        int `json:"cities"`
}

type ManifestCity struct {
	Name       string `json:"name"`
	File       string `json:"file"`
	SHA256     string `json:"sha256"`
	Size       int    `json:"size"`
	StoreCount int    `json:"store_count"`
	UpdatedAt  string `json:"updated_at"`
	Version    string `json:"version"`
}

type ManifestCatalog struct {
	File     string `json:"file"`
	SHA256   string `json:"sha256"`
	BoxCount int    `json:"box_count"`
}

type Manifest struct {
	Version     string                  `json:"version"`
	GeneratedAt string                  `json:"generated_at"`
	Counts      ManifestCounts          `json:"counts"`
	Cities      map[string]ManifestCity `json:"cities"`
	Catalog     ManifestCatalog         `json:"catalog"`
}

type FreshnessReport struct {
	GeneratedAt            string                  `json:"generated_at"`
	StaleDays              int                     `json:"stale_days"`
	Counts                 map[string]int          `json:"counts"`
	Freshness              map[string]int          `json:"freshness"`
	Cities                 map[string]CityReport   `json:"cities"`
	ObservationsHistorical []HistoricalObservation `json:"observations_historical"`
	StoresDormant          []DormantStore          `json:"stores_dormant"`
	ChangedStores          int                     `json:"-"`
	ChangedObservations    int                     `json:"-"`
}

type CityReport struct {
	Name                   string `json:"name"`
	Stores                 int    `json:"stores"`
	VisibleStores          int    `json:"visible_stores"`
	CommunityReported      int    `json:"community_reported"`
	Dormant                int    `json:"dormant"`
	Observations           int    `json:"observations"`
	ObservationsHistorical int    `json:"observations_historical"`
}

type HistoricalObservation struct {
	ID         string `json:"id"`
	StoreID    string `json:"store_id"`
	ObservedAt string `json:"observed_at"`
}

type DormantStore struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	LastVerifiedAt string `json:"last_verified_at"`
}

type Submission struct {
	Type                string   `json:"type"`
	FeedbackType        string   `json:"feedback_type,omitempty"`
	City                string   `json:"city"`
	StoreID             string   `json:"store_id,omitempty"`
	Name                string   `json:"name,omitempty"`
	Mall                string   `json:"mall,omitempty"`
	Floor               string   `json:"floor,omitempty"`
	Address             string   `json:"address,omitempty"`
	Latitude            *float64 `json:"latitude,omitempty"`
	Longitude           *float64 `json:"longitude,omitempty"`
	CoordinatePrecision string   `json:"coordinate_precision,omitempty"`
	SourceURL           string   `json:"source_url"`
	VisitedAt           string   `json:"visited_at"`
	ArknightsLevel      string   `json:"arknights_level,omitempty"`
	ProductTypes        []string `json:"product_types,omitempty"`
	BoxNos              []string `json:"box_nos,omitempty"`
	SourceType          string   `json:"source_type"`
	Notes               string   `json:"notes,omitempty"`
	PrivacyAck          bool     `json:"privacy_ack"`
}

// CloudSubmission is the JSON payload accepted by the mini-program cloud function.
type CloudSubmission struct {
	Submission
	RequestID string `json:"requestId"`
}

type DuplicateCandidate struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	Mall       string  `json:"mall"`
	DistanceKM float64 `json:"distance_km"`
	Reason     string  `json:"reason"`
}

type ValidationResult struct {
	Valid               bool                 `json:"valid"`
	Errors              []string             `json:"errors"`
	Warnings            []string             `json:"warnings"`
	DuplicateCandidates []DuplicateCandidate `json:"duplicate_candidates"`
	MatchedStore        *Store               `json:"matched_store,omitempty"`
}

type DataValidation struct {
	Errors   []string       `json:"errors"`
	Warnings []string       `json:"warnings"`
	Stats    map[string]int `json:"stats"`
}

type LabelPlan struct {
	Add    []string `json:"add"`
	Remove []string `json:"remove"`
}

type Change struct {
	Path    string `json:"path"`
	Content any    `json:"content"`
}

type ApplyResult struct {
	OK         bool     `json:"ok"`
	Error      string   `json:"error,omitempty"`
	Changes    []Change `json:"changes,omitempty"`
	RecordType string   `json:"record_type,omitempty"`
	RecordID   string   `json:"record_id,omitempty"`
}

type GitHubLabel struct {
	Name string `json:"name"`
}

func (l *GitHubLabel) UnmarshalJSON(data []byte) error {
	var s string
	if err := json.Unmarshal(data, &s); err == nil {
		l.Name = s
		return nil
	}
	type alias GitHubLabel
	var a alias
	if err := json.Unmarshal(data, &a); err != nil {
		return err
	}
	*l = GitHubLabel(a)
	return nil
}

type GitHubUser struct {
	Login string `json:"login"`
}

type GitHubIssue struct {
	Number    int           `json:"number"`
	Title     string        `json:"title"`
	Body      string        `json:"body"`
	HTMLURL   string        `json:"html_url"`
	Labels    []GitHubLabel `json:"labels"`
	User      GitHubUser    `json:"user"`
	CreatedAt string        `json:"created_at"`
	UpdatedAt string        `json:"updated_at"`
	State     string        `json:"state"`
}

type GitHubRepo struct {
	FullName string `json:"full_name"`
}

type IssueEvent struct {
	Action     string       `json:"action"`
	Issue      *GitHubIssue `json:"issue"`
	Label      *GitHubLabel `json:"label"`
	Repository *GitHubRepo  `json:"repository"`
	Sender     *GitHubUser  `json:"sender"`
}

func (e *IssueEvent) RepoName() string {
	if e != nil && e.Repository != nil && e.Repository.FullName != "" {
		return e.Repository.FullName
	}
	return ""
}

func (e *IssueEvent) Reviewer() string {
	if e != nil && e.Sender != nil && e.Sender.Login != "" {
		return e.Sender.Login
	}
	return "unknown"
}

func (i *GitHubIssue) LabelNames() []string {
	if i == nil {
		return nil
	}
	out := make([]string, 0, len(i.Labels))
	for _, l := range i.Labels {
		out = append(out, l.Name)
	}
	return out
}

func (i *GitHubIssue) HasLabel(name string) bool {
	for _, l := range i.Labels {
		if l.Name == name {
			return true
		}
	}
	return false
}

type IssueResult struct {
	Action              string               `json:"action"`
	Issue               int                  `json:"issue"`
	Type                string               `json:"type,omitempty"`
	Valid               bool                 `json:"valid"`
	Errors              []string             `json:"errors,omitempty"`
	Warnings            []string             `json:"warnings,omitempty"`
	DuplicateCandidates []DuplicateCandidate `json:"duplicate_candidates,omitempty"`
	AddLabels           []string             `json:"add_labels,omitempty"`
	RemoveLabels        []string             `json:"remove_labels,omitempty"`
	Comment             string               `json:"comment,omitempty"`
	Skipped             string               `json:"skipped,omitempty"`
}

func ptr[T any](v T) *T { return &v }

func timeNow() time.Time { return time.Now().UTC() }

func formatError(format string, args ...any) string { return fmt.Sprintf(format, args...) }
