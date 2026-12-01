package resources

import (
	"context"
	"fmt"
	authapp "github.com/cmstar/jumpaccess/internal/application/auth"

	connectapp "github.com/cmstar/jumpaccess/internal/application/connect"
	projectconfig "github.com/cmstar/jumpaccess/internal/config"
	"github.com/cmstar/jumpaccess/internal/credential"
	"github.com/cmstar/jumpaccess/internal/jumpserver"
)

type ConfigLoader interface {
	Load() (projectconfig.Config, error)
}

type TokenManager interface {
	EnsureFresh(context.Context, string) (credential.Token, error)
}

type API interface {
	connectapp.AssetAPI
	ListAssetsByIDs(context.Context, []string) ([]jumpserver.Asset, error)
	ListOrganizations(context.Context) ([]jumpserver.Organization, error)
}

type Service struct {
	Config ConfigLoader
	Tokens TokenManager
	NewAPI func(site, accessToken, organization string) (API, error)
}

func (s Service) ListOrganizations(ctx context.Context, requestedProfile string) ([]jumpserver.Organization, error) {
	profile, configured, err := s.resolveProfile(requestedProfile)
	if err != nil {
		return nil, err
	}
	api, err := s.client(ctx, profile, configured.URL, "")
	if err != nil {
		return nil, err
	}
	return api.ListOrganizations(ctx)
}

func (s Service) ListAssetsByIDs(ctx context.Context, requestedProfile, organization string, ids []string) ([]jumpserver.Asset, error) {
	api, err := s.assetClient(ctx, requestedProfile, organization)
	if err != nil {
		return nil, err
	}
	return api.ListAssetsByIDs(ctx, ids)
}

func (s Service) ListAssets(ctx context.Context, requestedProfile, organization, search string, offset, limit int) (jumpserver.AssetPage, error) {
	api, err := s.assetClient(ctx, requestedProfile, organization)
	if err != nil {
		return jumpserver.AssetPage{}, err
	}
	return api.ListAssets(ctx, jumpserver.AssetQuery{Search: search, Offset: offset, Limit: limit})
}

func (s Service) FindAsset(ctx context.Context, requestedProfile, organization, reference string) (jumpserver.AssetDetail, error) {
	api, err := s.assetClient(ctx, requestedProfile, organization)
	if err != nil {
		return jumpserver.AssetDetail{}, err
	}
	return connectapp.ResolveAsset(ctx, api, reference)
}

// GetAssetByID 只按明确 ID 查询，不使用人用入口的名称首次匹配逻辑。
func (s Service) GetAssetByID(ctx context.Context, requestedProfile, organization, id string) (jumpserver.AssetDetail, error) {
	if id == "" {
		return jumpserver.AssetDetail{}, fmt.Errorf("asset ID is required")
	}
	profile, configured, err := s.resolveProfile(requestedProfile)
	if err != nil {
		return jumpserver.AssetDetail{}, err
	}
	api, err := s.client(ctx, profile, configured.URL, organization)
	if err != nil {
		return jumpserver.AssetDetail{}, err
	}
	asset, err := api.GetAsset(ctx, id)
	if err != nil {
		return jumpserver.AssetDetail{}, err
	}
	if asset.ID != id {
		return jumpserver.AssetDetail{}, fmt.Errorf("asset response ID does not match request")
	}
	return asset, nil
}

func (s Service) assetClient(ctx context.Context, requestedProfile, organization string) (API, error) {
	profile, configured, err := s.resolveProfile(requestedProfile)
	if err != nil {
		return nil, err
	}
	if organization == "" {
		organization = configured.Organization
	}
	return s.client(ctx, profile, configured.URL, organization)
}

func (s Service) resolveProfile(requested string) (string, projectconfig.Profile, error) {
	configuration, err := s.Config.Load()
	if err != nil {
		return "", projectconfig.Profile{}, err
	}
	profile := requested
	if profile == "" {
		profile = configuration.CurrentProfile
	}
	configured, ok := configuration.Profiles[profile]
	if !ok {
		return "", projectconfig.Profile{}, fmt.Errorf("profile %q does not exist", profile)
	}
	return profile, configured, nil
}

func (s Service) client(ctx context.Context, profile, site, organization string) (API, error) {
	token, err := s.Tokens.EnsureFresh(ctx, profile)
	if err != nil {
		return nil, err
	}
	if err := authapp.ValidateTokenSite(token, site); err != nil {
		return nil, err
	}
	if s.NewAPI == nil {
		return nil, fmt.Errorf("JumpServer API client is unavailable")
	}
	return s.NewAPI(site, token.AccessToken, organization)
}
